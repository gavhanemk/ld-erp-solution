import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { z } from 'zod'
import { requireAnyPermission, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { AppError } from '../middleware/errorHandler'
import { writeAuditLog } from '../lib/audit'
import { samplingEnabled } from '../lib/pilot'
import { removeObject, signedDownloadUrl, signedUploadUrl, storagePathFor } from '../lib/storage'
import { peekStyleCode } from '../lib/masterCode'
import { createItemRecord } from '../lib/itemMaster'
import { colourMaster } from '../lib/styleColours'
import { addParameterValue } from '../lib/parameterValues'
import { styleInclude } from '../lib/styleSave'
import {
  SAMPLE_MATERIAL_TYPES,
  normaliseSpec,
  qtyCells,
  returnCells,
  sendCells,
} from '@ld-erp/shared'
import { getPrintHeader } from '../lib/printData'
import { getReaderConfig } from '../lib/aiConfig'
import { saveTechPackDraft, techPackView } from '../services/sampleTechPack.service'
import { latestRead, readTechPack } from '../services/techPackReader/read'
import { fillFromRead, planOfRead, saveChecklist, techPackPlanSchema } from '../services/techPackReader/fill'
import {
  createSampleSchema,
  sampleActionSchema,
  sampleAttachmentListSchema,
  techPackDraftSchema,
  techPackChecklistSchema,
  techPackFillSchema,
  sampleItemSearchSchema,
  sampleMaterialBatchSchema,
  sampleStepDoneSchema,
  sampleUploadUrlSchema,
} from '../schemas/sampling.schemas'
import {
  measurementPointName,
  measurementTolerance,
  measurementUnit,
} from '../schemas/master.schemas'
import {
  SAMPLE_FILE_FOLDER,
  actOnMaterials,
  actOnSample,
  actOnStepDone,
  attachmentLock,
  createSample,
  fileLimitProblem,
  measurementPointOption,
  routeTemplate,
  routingAsRoute,
  sampleDetail,
  sampleIdOf,
  sampleItemOption,
  sampleLookups,
  searchSampleItems,
  storeLineStores,
  type SampleAfterCommit,
} from '../services/sampling.service'
import { costSheetOf } from '../services/sampleCost.service'
import {
  costSheetList,
  decisionList,
  dispatchList,
  dueWhere,
  sampleDashboard,
  floorRounds,
  handoverList,
  jobWorkList,
  materialNeeds,
  sampleHoldings,
} from '../services/sampleLists.service'
import {
  DELETE_ONLY_DRAFTS,
  binSample,
  binnedSamples,
  deleteSampleForGood,
  restoreSample,
} from '../services/sampleBin.service'
import { handoverStanding, handoverWithoutMoney } from '../services/sampleHandover.service'
import { sampleEWay } from '../services/sampleMaking.service'
import { routingsFor } from '../services/route.service'
import { sampleNeeds } from '../services/sampleSourcing.service'
import { activeSampleStores } from '../lib/sampleStore'
import { shareFree } from '../services/brandStock.service'
import { withHsnRates } from '../lib/hsn'

const router = Router()
// Off unless this server has Sampling switched on (lib/pilot.ts).
router.use((_req, res, next) =>
  samplingEnabled()
    ? next()
    : res.status(404).json({
        success: false,
        message: 'Sampling is not switched on on this server.',
      })
)
router.use(requirePermission('sampling', 'view'))
const T = { timeout: 60000, maxWait: 15000 }
function visible(row: Awaited<ReturnType<typeof sampleDetail>>, req: AuthRequest) {
  // Each file says whether it can still be removed, by the rule DETACH applies,
  // so the screen never offers a removal the server will refuse.
  const attachments = row.attachments.map((f) => {
    const lockedReason = attachmentLock(row, f)
    return { ...f, removable: !lockedReason, lockedReason }
  })
  const values = userCan(req.user, 'accounts', 'view')
  // A step's labour, an outside unit's charge and the sample's other charges:
  // for whoever records them, and for accounts.
  const labour = values || userCan(req.user, 'sampling', 'edit')
  // The cost sheet as a whole: for whoever finalises it, and for accounts.
  const costs = values || userCan(req.user, 'sampling', 'approve')
  const shown = {
    ...row,
    attachments,
    costSheet: costs ? row.costSheet : null,
    // The handover's rates and costs a piece are the cost sheet's.
    rounds: costs ? row.rounds : row.rounds.map((r) => ({ ...r, handover: handoverWithoutMoney(r.handover) as typeof r.handover })),
    charges: labour ? row.charges : row.charges.map(({ amount, ...c }) => c),
    events: row.events.map((e) => withoutAmounts(e, labour, costs)),
  }
  if (values) return shown
  return {
    ...shown,
    rounds: shown.rounds.map((r) => ({
      ...r,
      materials: r.materials.map(({ issuedValue, returnedValue, ...m }) => m),
      stages: labour ? r.stages : r.stages.map(({ labourAmount, labourNote, ...s }) => s),
      jobWorks: labour
        ? r.jobWorks
        : r.jobWorks.map((j) => ({ ...j, returns: j.returns.map(({ chargeAmount, ...x }) => x) })),
      // What sending samples cost is a sampling charge too.
      dispatches: labour ? r.dispatches : r.dispatches.map(({ courierCharge, ...x }) => x),
    })),
    // What leftovers were carried at is a value too.
    closeOuts: row.closeOuts.map(({ value, ...c }) => c),
  }
}
/**
 * What an event says of money, to the people who see it: labour, outside
 * units' and other charges to those who record them (a labour note says who
 * was paid and how), the finalised total to those who see the cost sheet.
 */
function withoutAmounts<E extends { action: string; detail: unknown }>(e: E, labour: boolean, costs: boolean): E {
  const charges = ['STEP_LABOUR', 'JOB_RETURN', 'JOB_CHARGE', 'ADD_CHARGE', 'REMOVE_CHARGE', 'DISPATCH_CHARGE']
  const hidden = (charges.includes(e.action) && !labour) || (e.action === 'FINALISE_COST' && !costs)
  if (!hidden) return e
  const detail = (e.detail ?? {}) as { data?: Record<string, unknown> }
  if (!detail.data || typeof detail.data !== 'object') return e
  const { amount, was, charge, total, perPiece, ...data } = detail.data
  if (e.action === 'STEP_LABOUR') delete data.note
  return { ...e, detail: { ...detail, data } }
}
router.get('/lookups', async (_req, res) => {
  const [lookups, reader] = await Promise.all([prisma.$transaction(sampleLookups, T), getReaderConfig()])
  // Whether Files offers Read: the reader is switched on and has a key to read with. Only that, never the key.
  res.json({ success: true, data: { ...lookups, readerOn: reader.enabled && !!reader.apiKey } })
})
/** The company's letterhead for the tech pack's pages, with Sampling rights (the purchase one needs Purchase). */
router.get('/print-header', async (_req, res) =>
  res.json({ success: true, data: await getPrintHeader('STP') })
)
/**
 * What still has to be bought for samples (one request with ?requestId=):
 * the lines "Raise purchase order" puts on an order, with the sample stores
 * the goods are delivered to. The order form's own "Select from sample needs"
 * reads the same list (GET /purchase/sample-needs).
 */
router.get('/needs', async (req, res) => {
  const q = z
    .object({
      requestId: z.string().trim().max(100).optional(),
      q: z.string().trim().max(100).default(''),
      includeDone: z.enum(['true', 'false']).optional(),
    })
    .parse(req.query)
  const [needs, sampleStores] = await Promise.all([
    sampleNeeds(prisma, { requestId: q.requestId, q: q.q, includeDone: q.includeDone === 'true' }),
    activeSampleStores(prisma),
  ])
  // Each item at its HSN code's GST, as the order form fills a picked line.
  const items = await withHsnRates(prisma, needs.map((n) => n.item as unknown as Record<string, unknown>))
  res.json({
    success: true,
    data: { needs: needs.map((n, i) => ({ ...n, item: items[i] })), sampleStores },
  })
})
/** The usual making route from the Operation master, for a round's route to start from. */
router.get('/route-template', async (_req, res) =>
  res.json({ success: true, data: await routeTemplate(prisma) })
)

// ── Materials for the sample BOM ─────────────────────────────────────────────
//
// The BOM's picker searches the materials in use; one the buyer's tech pack
// names that we have never bought is added here, by the item master's own
// rules (lib/itemMaster), without masters rights.

router.get('/items/search', async (req, res) => {
  const q = sampleItemSearchSchema.parse(req.query)
  res.json({ success: true, data: await searchSampleItems(prisma, q.q, q.limit) })
})

/**
 * A buyer's colour added from a sample's style form (14 Dec 2026): into
 * Masters → Parameters → Colour, as Masters adds one, by whoever may make the
 * sample's style. One spelling everywhere still holds.
 */
router.post(
  '/colours',
  requireAnyPermission([
    ['sampling', 'create'],
    ['sampling', 'edit'],
  ]),
  async (req: AuthRequest, res) => {
    const { name } = z
      .object({ name: z.string().trim().min(1, 'Type the colour').max(50, 'Keep the colour to 50 characters') })
      .strict()
      .parse(req.body)
    const colour = await prisma.$transaction(async (tx) => {
      const { parameterId } = await colourMaster(tx)
      return addParameterValue(tx, parameterId, name)
    })
    await writeAuditLog(req, {
      module: 'masters',
      action: 'CREATE',
      entityType: 'ParameterValue',
      entityId: colour.id,
      after: { ...colour, parameter: 'Colour', from: 'sample style form' },
    })
    res.status(201).json({ success: true, data: colour })
  }
)
/**
 * A measurement point typed on a sample's Measurements part and not in
 * Masters → Measurement Parameters yet (owner, 15 Dec 2026): added there, for
 * the sample's garment type, by whoever may make or edit a sample. A name the
 * master already has, in any capitals, is the master's point: given back, not
 * added twice — with whether it is switched on, so a switched-off one is not
 * called one every sample is offered.
 */
router.post(
  '/measurement-points',
  requireAnyPermission([
    ['sampling', 'create'],
    ['sampling', 'edit'],
  ]),
  async (req: AuthRequest, res) => {
    const d = z
      .object({
        name: measurementPointName,
        tolerance: measurementTolerance,
        unit: measurementUnit.optional(),
        garmentType: z.string().trim().max(100).nullable().optional(),
      })
      .strict()
      .parse(req.body)
    const { point, made } = await prisma.$transaction(async (tx) => {
      const found = await tx.measurementParameter.findFirst({
        where: { name: { equals: d.name, mode: 'insensitive' } },
      })
      if (found) return { point: found, made: false }
      const point = await tx.measurementParameter.create({
        data: {
          name: d.name,
          tolerance: d.tolerance ?? null,
          unit: d.unit ?? 'cm',
          garmentTypes: d.garmentType ? [d.garmentType] : [],
        },
      })
      return { point, made: true }
    })
    if (made)
      await writeAuditLog(req, {
        module: 'masters',
        action: 'CREATE',
        entityType: 'MeasurementParameter',
        entityId: point.id,
        after: { ...point, from: 'sample measurements' },
      })
    res
      .status(made ? 201 : 200)
      .json({ success: true, data: measurementPointOption(point), isActive: point.isActive })
  }
)
router.post('/items', requirePermission('sampling', 'edit'), async (req: AuthRequest, res) => {
  // A material added from a sample is always coded from its category and in
  // use: typing a code of one's own, or adding one switched off, is for
  // somebody with masters rights.
  const body = { ...((req.body ?? {}) as Record<string, unknown>) }
  delete body.code
  delete body.isActive
  const created = await createItemRecord(body, { types: SAMPLE_MATERIAL_TYPES })
  // An item is a masters record wherever it is made, audited as Masters → Items audits one.
  await writeAuditLog(req, {
    module: 'masters',
    action: 'CREATE',
    entityType: 'Item',
    entityId: created.id,
    after: created,
  })
  res.status(201).json({ success: true, data: sampleItemOption(created) })
})
router.get('/', async (req: AuthRequest, res) => {
  const q = z
    .object({
      view: z.enum(['Requests', 'Sampling floor', 'Reviews', 'Handover']).default('Requests'),
      q: z.string().max(150).default(''),
      page: z.coerce.number().int().min(1).default(1),
      export: z.enum(['true']).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(25),
      // "Show cancelled" switched off on the All tab.
      cancelled: z.enum(['hide']).optional(),
      // Late, or due this week: the dashboard's figures open All filtered (dueWhere).
      due: z.enum(['late', 'week']).optional(),
    })
    .parse(req.query)
  const search = q.q
    ? {
        OR: [
          { number: { contains: q.q, mode: 'insensitive' as const } },
          { title: { contains: q.q, mode: 'insensitive' as const } },
          { buyerRef: { contains: q.q, mode: 'insensitive' as const } },
          // The buyer asks by their own style number; the floor by ours.
          { buyerStyleRef: { contains: q.q, mode: 'insensitive' as const } },
          { style: { code: { contains: q.q, mode: 'insensitive' as const } } },
          { style: { name: { contains: q.q, mode: 'insensitive' as const } } },
        ],
      }
    : {}
  if (q.export) {
    if (!userCan(req.user, 'sampling', 'export'))
      return res
        .status(403)
        .json({ success: false, message: 'Sampling export permission is required.' })
    await writeAuditLog(req, {
      module: 'sampling',
      action: 'EXPORT',
      entityType: 'SampleRegister',
      entityId: 'register',
      after: { query: q.q, view: q.view },
    })
  }
  const states: Record<string, string[]> = {
    'Sampling floor': ['RELEASED', 'QC_FAILED'],
    Reviews: ['QC_PASSED', 'SUBMITTED'],
    Handover: ['APPROVED'],
  }
  // Requests in the recycle bin are shown only in the bin.
  const where = {
    ...search,
    deletedAt: null,
    ...(q.cancelled === 'hide' ? { cancelledAt: null } : {}),
    ...(q.due ? dueWhere(q.due) : {}),
    ...(states[q.view] ? { state: { in: states[q.view] } } : {}),
  }
  const [data, total] = await prisma.$transaction([
    prisma.sampleRequest.findMany({
      where,
      take: q.limit,
      skip: (q.page - 1) * q.limit,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { name: true } },
        brand: { select: { name: true } },
        style: { select: { code: true, name: true, stage: true } },
        rounds: {
          orderBy: { revision: 'desc' },
          take: 1,
          select: { id: true, revision: true, state: true, handover: true, releasedAt: true },
        },
        charges: { where: { removedAt: null }, select: { id: true }, take: 1 },
      },
    }),
    prisma.sampleRequest.count({ where }),
  ])
  res.json({
    success: true,
    // The finalised cost sheet is for those who see costs, on the request itself;
    // of a handover the register shows only whether it is prepared and accepted.
    data: data.map(({ costSheet, charges, ...r }) => ({
      ...r,
      rounds: r.rounds.map((x) => ({ ...x, handover: handoverStanding(x.handover) as typeof x.handover })),
      // Why Delete is greyed on the row; the server checks it all again on delete.
      deleteBlock:
        r.rounds[0]?.revision !== 1 || r.rounds[0]?.state !== 'DRAFT' || r.rounds[0]?.releasedAt
          ? DELETE_ONLY_DRAFTS
          : charges.length
            ? 'A charge is recorded on this request. Remove the charge first, or cancel the request instead.'
            : null,
    })),
    pagination: { page: q.page, limit: q.limit, total, pages: Math.ceil(total / q.limit) },
  })
})
router.post('/', requirePermission('sampling', 'create'), async (req: AuthRequest, res) => {
  const data = createSampleSchema.parse(req.body)
  let row
  try {
    row = await prisma.$transaction((tx) => createSample(tx, data, req.user!), T)
  } catch (e) {
    // Two copies of one create can arrive before either transaction sees it.
    if ((e as { code?: string }).code !== 'P2002') throw e
    const existing = await prisma.sampleRequest.findUnique({ where: { clientKey: data.clientKey } })
    if (!existing) throw e
    row = await prisma.$transaction((tx) => sampleDetail(tx, existing.id, { pool: true }), T)
  }
  await writeAuditLog(req, {
    module: 'sampling',
    action: 'CREATE',
    entityType: 'SampleRequest',
    entityId: row.id,
    after: { number: row.number },
  })
  res.status(201).json({ success: true, data: visible(row, req) })
})
router.get('/:id/print', async (req: AuthRequest, res) => {
  const data = await prisma.$transaction(async (tx) => {
    const [request, company, lookups] = await Promise.all([
      sampleDetail(tx, req.params.id),
      tx.company.findFirst({
        select: {
          name: true,
          address: true,
          city: true,
          state: true,
          pincode: true,
          phone: true,
          email: true,
          logoUrl: true,
        },
      }),
      sampleLookups(tx),
    ])
    // Names only (one plain Files box, 12 Dec 2026): a printed sheet cannot
    // open a file, and storage paths are not for paper.
    const attachments = request.attachments.map((f) => ({
      id: f.id,
      roundId: f.roundId,
      fileName: f.fileName,
      createdAt: f.createdAt,
    }))
    return { request: { ...visible(request, req), attachments }, company, lookups }
  }, T)
  res.json({ success: true, data })
})

/**
 * The job-work challan that goes with sample pieces to an outside unit: our
 * number from the job-work series, the unit as consignee, the pieces by
 * colour and size, and what has come back on it. Sample pieces are not
 * stock, and nothing is charged on the challan.
 */
router.get('/job-work/:jobId/print', async (req, res) => {
  const job = await prisma.sampleJobWork.findUnique({
    where: { id: req.params.jobId },
    include: {
      vendor: {
        select: {
          name: true,
          code: true,
          gstin: true,
          phone: true,
          address: true,
          city: true,
          state: true,
          stateCode: true,
          pincode: true,
        },
      },
      stage: { select: { name: true, sequence: true } },
      round: {
        select: {
          revision: true,
          request: {
            select: {
              id: true,
              number: true,
              title: true,
              buyerStyleRef: true,
              customer: { select: { name: true } },
              style: { select: { code: true, name: true } },
            },
          },
        },
      },
      returns: {
        where: { undoneAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, cells: true, receivedOn: true, theirChallanNo: true, noDocumentReason: true, receivedBy: true },
      },
    },
  })
  if (!job) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  const cells = sendCells(job.cells)
  const sizes = await prisma.size.findMany({
    where: { id: { in: [...new Set(cells.map((c) => c.sizeId))] } },
    select: { id: true, code: true, sequence: true },
  })
  const header = await getPrintHeader('JW')
  res.json({
    success: true,
    data: {
      ...header,
      job: {
        ...job,
        cells,
        returns: job.returns.map((r) => ({ ...r, cells: returnCells(r.cells) })),
      },
      sizes,
    },
  })
})

/** May see what a sample cost: whoever finalises it, and accounts. */
const seesCosts = (req: AuthRequest) =>
  userCan(req.user, 'sampling', 'approve') || userCan(req.user, 'accounts', 'view')
const COSTS_HIDDEN = 'You need sampling approve or accounts view permission to see what a sample cost.'

// Send out's e-way box: Job Work Out's rule on the job worker and the declared value.
router.get('/:id/e-way-check', async (req: AuthRequest, res) => {
  const q = z
    .object({ jobWorkerId: z.string().trim().min(1).max(100), value: z.coerce.number().min(0).max(1e10).default(0) })
    .parse(req.query)
  const data = await prisma.$transaction((tx) => sampleEWay(tx, q.jobWorkerId, q.value))
  res.json({ success: true, data })
})

/**
 * How much of an item each main store has free for a sample line "From our
 * store": central stock (never a brand's share) less what is kept aside for
 * requisitions, as the stock writer will count it at the issue.
 */
router.get('/:id/store-stock', async (req: AuthRequest, res) => {
  const { itemId } = z.object({ itemId: z.string().trim().min(1).max(100) }).parse(req.query)
  const data = await prisma.$transaction(async (tx) => {
    const stores = await tx.warehouse.findMany({
      where: storeLineStores,
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    })
    return Promise.all(
      stores.map(async (s) => {
        const share = await shareFree(tx, { itemId, warehouseId: s.id, brandId: null })
        return { id: s.id, name: s.name, qty: share.qty, held: share.held, free: share.free }
      })
    )
  })
  res.json({ success: true, data })
})

/**
 * What the sample cost, as its records stand now, and as finalised if it is.
 */
router.get('/:id/cost', async (req: AuthRequest, res) => {
  if (!seesCosts(req)) throw new AppError(COSTS_HIDDEN, 403, 'FORBIDDEN')
  const data = await prisma.$transaction(async (tx) => {
    const request = await sampleDetail(tx, req.params.id, { pool: true })
    return {
      live: await costSheetOf(tx, request),
      finalised: request.costFinalisedAt
        ? { sheet: request.costSheet, at: request.costFinalisedAt, by: request.costFinalisedBy }
        : null,
    }
  }, T)
  res.json({ success: true, data })
})
/**
 * The cost sheet for printing: the internal sheet line by line (kind=sheet),
 * or the buyer's Sample charges statement (kind=charges). The finalised one
 * when there is one, else as the records stand, marked provisional.
 */
router.get('/:id/cost/print', async (req: AuthRequest, res) => {
  if (!seesCosts(req)) throw new AppError(COSTS_HIDDEN, 403, 'FORBIDDEN')
  const kind = req.query.kind === 'charges' ? 'charges' : 'sheet'
  const data = await prisma.$transaction(async (tx) => {
    const request = await sampleDetail(tx, req.params.id, { pool: true })
    const sheet = request.costFinalisedAt ? request.costSheet : await costSheetOf(tx, request)
    return {
      sheet,
      finalised: request.costFinalisedAt
        ? { at: request.costFinalisedAt, by: request.costFinalisedBy }
        : null,
      request: {
        number: request.number,
        title: request.title,
        buyerRef: request.buyerRef,
        buyerStyleRef: request.buyerStyleRef,
        season: request.season,
        customer: request.customer,
        cancelledAt: request.cancelledAt,
      },
    }
  }, T)
  const header = await getPrintHeader(kind === 'charges' ? 'SCS' : 'SCOST')
  res.json({ success: true, data: { ...header, kind, ...data } })
})

/**
 * The Sample Delivery Challan that goes with samples to the buyer: our number
 * from its own series, the recipient, the pieces by colour and size, and how
 * they went. Samples are not stock and not a sale: no value is charged.
 */
router.get('/dispatch/:dispatchId/print', async (req, res) => {
  const dispatch = await prisma.sampleDispatch.findUnique({
    where: { id: req.params.dispatchId },
    select: {
      id: true,
      number: true,
      cells: true,
      recipient: true,
      address: true,
      mode: true,
      courier: true,
      awb: true,
      sentOn: true,
      returnable: true,
      expectedBack: true,
      declaredValue: true,
      notes: true,
      cancelledAt: true,
      cancelledBy: true,
      cancelReason: true,
      round: {
        select: {
          revision: true,
          specification: true,
          request: {
            select: {
              id: true,
              number: true,
              title: true,
              buyerRef: true,
              buyerStyleRef: true,
              season: true,
              customer: { select: { name: true, gstin: true, phone: true } },
              style: { select: { code: true, name: true } },
            },
          },
        },
      },
    },
  })
  if (!dispatch) throw new AppError('That challan does not exist.', 404, 'NOT_FOUND')
  const cells = qtyCells(dispatch.cells)
  const sizes = await prisma.size.findMany({
    where: { id: { in: [...new Set(cells.map((c) => c.sizeId))] } },
    select: { id: true, code: true, sequence: true },
  })
  const { specification, ...round } = dispatch.round
  const header = await getPrintHeader('SDC')
  res.json({
    success: true,
    data: {
      ...header,
      dispatch: {
        ...dispatch,
        cells,
        round: { ...round, milestone: normaliseSpec(specification).milestone },
      },
      sizes,
    },
  })
})

// ── Files kept against a request ─────────────────────────────────────────────
//
// The buyer's tech pack, patterns, photos, approvals. The same three steps as
// an order's files: ask for a link, send the file straight to storage, then
// file it. Filing and removing are the request's own actions (ATTACH and
// DETACH on /:id/actions), so they take its lock, check its version and leave
// an event in its history like every other change to a sample.

/** A link that works for a few minutes. The bucket itself stays private. */
router.get('/attachments/:attachmentId/link', async (req, res) => {
  const file = await prisma.sampleAttachment.findUnique({
    where: { id: req.params.attachmentId },
  })
  if (!file) throw new AppError('That file is no longer here', 404, 'NOT_FOUND')
  res.json({
    success: true,
    data: { url: await signedDownloadUrl(file.storagePath), fileName: file.fileName },
  })
})

const lockFacts = {
  cancelledAt: true,
  rounds: {
    select: { id: true, revision: true, state: true, releasedAt: true, handover: true },
  },
} as const

/**
 * The sample's tech pack (owner, 15 Dec 2026): its draft, its made versions
 * and the newest one's content. The draft is saved here, apart from the
 * sample, by whoever may make or edit a sample; a version is made by the
 * MAKE_TECH_PACK action.
 */
router.get('/:id/tech-packs', async (req, res) => {
  const found = await prisma.sampleRequest.findUnique({ where: { id: req.params.id }, select: { id: true } })
  if (!found) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: await prisma.$transaction((tx) => techPackView(tx, found.id), T) })
})
router.put(
  '/:id/tech-packs/draft',
  requireAnyPermission([
    ['sampling', 'create'],
    ['sampling', 'edit'],
  ]),
  async (req: AuthRequest, res) => {
    const d = techPackDraftSchema.parse(req.body)
    const draft = await prisma.$transaction(
      (tx) => saveTechPackDraft(tx, req.params.id, d, { name: req.user!.name }),
      T
    )
    res.json({ success: true, data: { draft } })
  }
)
/**
 * Reading a buyer's tech pack file with an AI model (LD-550). Read, and Read
 * again, is a POST: each press is one paid call and keeps one new row. The
 * newest read of the file is a GET, which costs nothing, so opening it again
 * is free.
 */
router.post(
  '/:id/attachments/:attachmentId/reads',
  requirePermission('sampling', 'edit'),
  async (req: AuthRequest, res) => {
    const data = await readTechPack(req.params.id, req.params.attachmentId, req.user!)
    res.status(201).json({ success: true, data })
  }
)
router.get('/:id/attachments/:attachmentId/reads/latest', async (req, res) => {
  res.json({ success: true, data: await latestRead(req.params.id, req.params.attachmentId) })
})
/**
 * Filling the sample from a kept read (LD-550). The plan is the review list as
 * the database has it now, so the screen and Fill always agree. Fill writes the
 * ticked values into the request, the latest round's specification and the tech
 * pack form in one transaction, under the request's lock, and audits each sample
 * action like `/:id/actions` does. The checklist's ticks are kept on the read.
 */
router.post('/:id/tech-pack-reads/:readId/plan', async (req, res) => {
  const d = techPackPlanSchema.parse(req.body)
  const data = await prisma.$transaction((tx) => planOfRead(tx, req.params.id, req.params.readId, d.techPackStart), T)
  res.json({ success: true, data })
})
router.post(
  '/:id/tech-pack-reads/:readId/fill',
  requirePermission('sampling', 'edit'),
  async (req: AuthRequest, res) => {
    const d = techPackFillSchema.parse(req.body)
    const after: SampleAfterCommit = { removeObjects: [] }
    const done = await prisma.$transaction(
      (tx) => fillFromRead(tx, req.params.id, req.params.readId, d, req.user!, after),
      T
    )
    for (const path of after.removeObjects) await removeObject(path).catch(() => {})
    // Each sample action the Fill ran is audited as `/:id/actions` audits it.
    for (const ran of done.ran)
      await writeAuditLog(req, {
        module: 'sampling',
        action: 'UPDATE',
        entityType: 'SampleRequest',
        entityId: done.request.id,
        after: { version: ran.version, action: ran.action, roundId: ran.roundId },
      })
    await writeAuditLog(req, {
      module: 'sampling',
      action: 'UPDATE',
      entityType: 'SampleTechPackRead',
      entityId: done.read.id,
      after: {
        appliedCount: Array.isArray(done.read.applied) ? done.read.applied.length : 0,
        attachmentId: done.read.attachmentId,
      },
    })
    res.json({ success: true, data: { request: visible(done.request, req), read: done.read } })
  }
)
router.put(
  '/:id/tech-pack-reads/:readId/checklist',
  requirePermission('sampling', 'edit'),
  async (req: AuthRequest, res) => {
    const d = techPackChecklistSchema.parse(req.body)
    const data = await prisma.$transaction((tx) => saveChecklist(tx, req.params.id, req.params.readId, d.done), T)
    res.json({ success: true, data })
  }
)
router.get('/:id/attachments', async (req, res) => {
  const q = sampleAttachmentListSchema.parse(req.query)
  const request = await prisma.sampleRequest.findUnique({
    where: { id: req.params.id },
    select: lockFacts,
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  const rows = await prisma.sampleAttachment.findMany({
    where: {
      requestId: req.params.id,
      ...(q.roundId ? { roundId: q.roundId === 'none' ? null : q.roundId } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
    },
    include: { uploadedBy: { select: { id: true, name: true } }, techPack: { select: { version: true } } },
    orderBy: { createdAt: 'asc' },
  })
  // Whether each can still be removed, by the rule DETACH applies.
  res.json({
    success: true,
    data: rows.map((f) => {
      const lockedReason = attachmentLock(request, f)
      return { ...f, removable: !lockedReason, lockedReason }
    }),
  })
})

/** Step one: a one-use link to send the file to. Nothing is recorded yet. */
router.post(
  '/:id/attachments/upload-url',
  // A tech pack's PDF is sent by whoever may make or edit a sample; any other file needs edit.
  (req, res, next) =>
    (req.body as { forTechPack?: unknown } | undefined)?.forTechPack === true
      ? requireAnyPermission([
          ['sampling', 'create'],
          ['sampling', 'edit'],
        ])(req, res, next)
      : requirePermission('sampling', 'edit')(req, res, next),
  async (req, res) => {
    const d = sampleUploadUrlSchema.parse(req.body)
    const request = await prisma.sampleRequest.findUnique({
      where: { id: req.params.id },
      select: { id: true, number: true, deletedAt: true, ...lockFacts },
    })
    if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
    if (request.deletedAt)
      throw new AppError(`${request.number} is in the recycle bin.`, 404, 'SAMPLE_BINNED')
    if (request.cancelledAt) throw new AppError('This request is cancelled.', 409, 'SAMPLE_RULE')
    // A tech pack version's PDF is made after a handover too, and kept apart
    // from the file limit (MAKE_TECH_PACK files it; 15 Dec 2026).
    if (!d.forTechPack && request.rounds.some((x) => x.handover))
      throw new AppError(
        'This request has a production handover. Its details are now frozen.',
        409,
        'SAMPLE_RULE'
      )
    if (d.roundId && !request.rounds.some((x) => x.id === d.roundId))
      throw new AppError('That round is not on this request.', 409, 'SAMPLE_RULE')
    // Refused early so nobody sends a file only to be turned away; ATTACH
    // counts again under the request's lock, which is the check that holds.
    // Every file of the request counts, whatever it is (12 Dec 2026).
    const here = await prisma.sampleAttachment.findMany({
      where: { requestId: request.id },
      select: { roundId: true, kind: true, createdAt: true, techPack: { select: { version: true } } },
    })
    const full = d.forTechPack ? null : fileLimitProblem(request, here)
    if (full) throw new AppError(full, 409, 'TOO_MANY_FILES')
    const path = storagePathFor(SAMPLE_FILE_FOLDER, request.id, d.fileName)
    const { uploadUrl } = await signedUploadUrl(path)
    res.json({ success: true, data: { uploadUrl, storagePath: path, fileName: d.fileName } })
  }
)
/**
 * The code a style made for this request would get, shown while it is being
 * made: the brand, garment and season decide it and it never changes, so the
 * merchandiser sees it before saving. Their own right, not the masters one.
 */
router.get(
  '/:id/next-style-code',
  requirePermission('sampling', 'edit'),
  async (req, res) => {
    const q = z
      .object({
        category: z.string().trim().max(100).default(''),
        season: z.string().trim().max(50).default(''),
      })
      .parse(req.query)
    const request = await prisma.sampleRequest.findUnique({
      where: { id: req.params.id },
      select: { brandId: true },
    })
    if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
    res.json({
      success: true,
      data: { code: await peekStyleCode({ brandId: request.brandId, ...q }) },
    })
  }
)
/**
 * The request's own style whole, for Edit style, which opens the Masters style
 * form on it (14 Dec 2026): read with Sampling rights, as only this request's.
 */
router.get('/:id/style', async (req, res) => {
  const request = await prisma.sampleRequest.findUnique({
    where: { id: req.params.id },
    select: { style: { include: styleInclude } },
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  if (!request.style) throw new AppError('This request has no style yet.', 404, 'NO_STYLE')
  res.json({ success: true, data: request.style })
})
/**
 * The production routings the request's style could take, best fit first
 * (routingsFor, as an order is offered them), for a round's route to start
 * from. Read only; the round's route is saved with its specification.
 */
router.get('/:id/routings', async (req, res) => {
  const request = await prisma.sampleRequest.findUnique({
    where: { id: req.params.id },
    select: { styleId: true },
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  const routings = request.styleId ? await routingsFor(prisma, [request.styleId]) : []
  res.json({
    success: true,
    data: routings.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      version: r.version,
      style: r.style,
      category: r.category,
      applies: r.applies,
      problem: r.problem,
      steps: r.steps.length,
    })),
  })
})
/** One routing's steps as a round's route rows, without rates. */
router.get('/:id/routings/:routingId/steps', async (req, res) => {
  const request = await prisma.sampleRequest.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  })
  if (!request) throw new AppError('Sample request not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: await routingAsRoute(prisma, req.params.routingId) })
})
/**
 * The Materials tabs (11 Dec 2026), across all samples: Material Needs, and
 * what each request holds in the sample stores (Sample Store; Leftovers with
 * ?leftovers=true). Before `/:id`, which would take them.
 */
const listQuery = z.object({ q: z.string().trim().max(100).default('') })
router.get('/material-needs', async (req, res) => {
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => materialNeeds(tx, q), T) })
})
// The Making & QC tabs: On the Floor (QC Due with ?qc=true) and Job Work Challans.
router.get('/floor', async (req, res) => {
  const { q, qc } = listQuery.extend({ qc: z.enum(['true', 'false']).optional() }).parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => floorRounds(tx, { q, qc: qc === 'true' }), T) })
})
router.get('/job-work', async (req, res) => {
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => jobWorkList(tx, q), T) })
})
// The Buyer & Handover tabs: Delivery Challans, Buyer Decisions, Cost Sheets, Handover.
// The Sampling dashboard: each figure counted by the list it opens.
router.get('/dashboard', async (_req, res) => {
  res.json({ success: true, data: await prisma.$transaction((tx) => sampleDashboard(tx), T) })
})
router.get('/dispatches', async (req, res) => {
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => dispatchList(tx, q), T) })
})
router.get('/decisions', async (req, res) => {
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => decisionList(tx, q), T) })
})
router.get('/handovers', async (req, res) => {
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => handoverList(tx, q), T) })
})
router.get('/cost-sheets', async (req: AuthRequest, res) => {
  // What samples cost is for those who see costs, as on the sample itself.
  if (!seesCosts(req)) throw new AppError(COSTS_HIDDEN, 403, 'FORBIDDEN')
  const { q } = listQuery.parse(req.query)
  res.json({ success: true, data: await prisma.$transaction((tx) => costSheetList(tx, q), T) })
})
router.get('/holdings', async (req, res) => {
  const { q, leftovers } = listQuery.extend({ leftovers: z.enum(['true', 'false']).optional() }).parse(req.query)
  res.json({
    success: true,
    data: await prisma.$transaction((tx) => sampleHoldings(tx, { q, leftovers: leftovers === 'true' }), T),
  })
})
/** Requests in the recycle bin, for Settings → Recycle bin. Before `/:id`, which would take it. */
router.get('/recycle-bin', async (_req, res) => {
  res.json({ success: true, data: await prisma.$transaction((tx) => binnedSamples(tx), T) })
})
/**
 * Deleting, two ways, as a purchase order is: to the recycle bin (the
 * default), or permanently (`?permanent=1`), from the register or the bin.
 * Only a request never released; the people who may cancel one may delete it.
 */
router.delete('/:id', requirePermission('sampling', 'approve'), async (req: AuthRequest, res) => {
  const permanent = req.query.permanent === '1' || req.query.permanent === 'true'
  if (permanent) {
    const done = await prisma.$transaction((tx) => deleteSampleForGood(tx, req.params.id), T)
    for (const path of done.removeObjects) await removeObject(path).catch(() => {})
    await writeAuditLog(req, {
      module: 'sampling',
      action: 'DELETE',
      entityType: 'SampleRequest',
      entityId: req.params.id,
      after: { permanent: true },
    })
    return res.json({ success: true, message: done.message })
  }
  const message = await prisma.$transaction((tx) => binSample(tx, req.params.id, req.user!), T)
  await writeAuditLog(req, {
    module: 'sampling',
    action: 'DELETE',
    entityType: 'SampleRequest',
    entityId: req.params.id,
    after: { recycleBin: true },
  })
  res.json({ success: true, message })
})
router.post('/:id/restore', requirePermission('sampling', 'approve'), async (req: AuthRequest, res) => {
  const message = await prisma.$transaction((tx) => restoreSample(tx, req.params.id, req.user!), T)
  await writeAuditLog(req, {
    module: 'sampling',
    action: 'UPDATE',
    entityType: 'SampleRequest',
    entityId: req.params.id,
    after: { restored: true },
  })
  res.json({ success: true, message })
})
router.get('/:id', async (req: AuthRequest, res) =>
  res.json({
    success: true,
    data: visible(
      // By id or by number: a sample's own address carries its number.
      await prisma.$transaction(
        async (tx) => sampleDetail(tx, await sampleIdOf(tx, req.params.id), { pool: true }),
        T
      ),
      req
    ),
  })
)
// Several material lines in one save, all or nothing: the round's issue, or what was used.
router.post('/:id/materials', async (req: AuthRequest, res) => {
  const cmd = sampleMaterialBatchSchema.parse(req.body)
  const row = await prisma.$transaction(
    (tx) => actOnMaterials(tx, req.params.id, cmd, req.user!),
    T
  )
  await writeAuditLog(req, {
    module: 'sampling',
    action: 'UPDATE',
    entityType: 'SampleRequest',
    entityId: row.id,
    after: { version: row.version, action: 'MATERIAL', roundId: cmd.roundId, lines: cmd.lines.length },
  })
  res.json({ success: true, data: visible(row, req) })
})
// Step done: what waits at a step of our own floor, worked and handed on, in one click.
router.post('/:id/step-done', async (req: AuthRequest, res) => {
  const cmd = sampleStepDoneSchema.parse(req.body)
  const { row, done } = await prisma.$transaction(
    (tx) => actOnStepDone(tx, req.params.id, cmd, req.user!),
    T
  )
  await writeAuditLog(req, {
    module: 'sampling',
    action: 'UPDATE',
    entityType: 'SampleRequest',
    entityId: row.id,
    after: { version: row.version, action: 'STEP_DONE', roundId: cmd.roundId, ...done },
  })
  res.json({ success: true, data: visible(row, req), done })
})
router.post('/:id/actions', async (req: AuthRequest, res) => {
  const cmd = sampleActionSchema.parse(req.body)
  const after: SampleAfterCommit = { removeObjects: [] }
  const row = await prisma.$transaction(
    (tx) => actOnSample(tx, req.params.id, cmd, req.user!, after),
    T
  )
  // Files whose rows went with the committed action. Best effort: a file left
  // behind only wastes space, while its row is already gone.
  for (const path of after.removeObjects) await removeObject(path).catch(() => {})
  await writeAuditLog(req, {
    module: 'sampling',
    action: cmd.action === 'DECIDE' ? 'APPROVE' : 'UPDATE',
    entityType: 'SampleRequest',
    entityId: row.id,
    // The round the event names: for a file, its own round, not the one on screen.
    after: { version: row.version, action: cmd.action, roundId: after.eventRoundId ?? null },
  })
  // A style made or changed here is a masters record like any other, and its
  // history is looked for under its own name, before and after in full.
  if (after.styleAudit)
    await writeAuditLog(req, {
      module: 'masters',
      action: after.styleAudit.action,
      entityType: 'Style',
      entityId: after.styleAudit.styleId,
      before: after.styleAudit.before,
      after: after.styleAudit.after,
    })
  // What a handover made in Masters: draft BOMs and a routing, each under its own name.
  for (const a of after.mastersAudit ?? [])
    await writeAuditLog(req, {
      module: 'masters',
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
      after: a.after,
    })
  // What the action allowed but the screen should say: a route with no check.
  res.json({ success: true, data: visible(row, req), warnings: after.warnings ?? [] })
})
export default router
