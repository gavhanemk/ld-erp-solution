import { z } from 'zod'
import {
  PROCESS_KINDS,
  SAMPLE_ATTACHMENT_KINDS,
  SAMPLE_CLOSEOUT_KINDS,
  SAMPLE_REASON_MIN,
  SAMPLE_MATERIAL_SOURCES,
  SAMPLE_MEASURE_MAX_ENTRIES,
  SAMPLE_MEASURE_MAX_POINTS,
  SAMPLE_ROUTE_MAX_STEPS,
  SAMPLE_ROUTE_MIN_STEPS,
  SAMPLE_CONSTRUCTION_MAX_ROWS,
  STEP_EXECUTIONS,
  SAMPLE_MONEY_MAX,
  SAMPLE_DECISION_RESULTS,
  SAMPLE_DISPATCH_MODES,
  SAMPLE_CHARGE_KINDS,
  SKETCH_VIEWS,
  ARTWORK_TECHNIQUES,
  TECH_PACK_MAX_ARTWORK,
  TECH_PACK_MAX_CALLOUTS,
  TECH_PACK_MAX_SKETCHES,
  TECH_PACK_SECTIONS,
} from '@ld-erp/shared'
import { MAX_FILE_BYTES } from '../lib/storage'
import { createStyleSchema, newStyleRoutingSchema } from './master.schemas'
const text =(max = 500) => z.string().trim().min(1, 'Fill in this field').max(max)
// Optional words from the tech pack. Left out on an edit means unchanged; an
// empty box is saved as nothing.
const optionalText = (max: number) =>
  z.string().trim().max(max, `Keep this to ${max} characters`).nullable().optional()
const id = text(100)
const qty = z.number().positive().max(999999).multipleOf(0.001)
// Drafts keep the same JSON shape as released specifications. Blank values and
// unfinished rows are allowed; bounds and any supplied master IDs remain checked.
const draftText = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters`)
// A link that may be empty: a blank box is no link.
const optionalLink = draftText(100)
  .nullable()
  .default(null)
  .transform((v) => v || null)

/** One colour of the round and its pieces by size. */
const colourRow = z.object({
  colour: draftText(50),
  sizes: z
    .array(
      z.object({
        sizeId: draftText(100),
        qty: z
          .number()
          .int('Pieces are whole numbers')
          .min(0, 'Pieces cannot be negative')
          .max(1000, 'Up to 1000 pieces of one size'),
      })
    )
    .max(30, 'Up to 30 sizes in one colour'),
})
const measurement = z.object({
  name: draftText(100),
  sizeId: draftText(100),
  target: z.number().min(0).max(10000),
  tolerance: z.number().min(0).max(100),
  unit: z.enum(['cm', 'in']),
})
/**
 * A step of the making route. Name, kind and department follow the process
 * when left out. The name may be as long as the process's own (the Operation
 * master's 200), which fills it; the instructions as long as a routing step's
 * (500), which the route becomes at handover.
 */
const routeStep = z.object({
  operationId: draftText(100),
  name: draftText(200).default(''),
  kind: z.enum(PROCESS_KINDS).default('OTHER'),
  departmentId: draftText(100).default(''),
  execution: z
    .enum(STEP_EXECUTIONS, {
      errorMap: () => ({ message: 'Say whether the step is done here or outside' }),
    })
    .default('IN_HOUSE'),
  contractorId: optionalLink,
  vendorId: optionalLink,
  instructions: draftText(500).default(''),
})
/**
 * A line of the sample BOM, as the screen sends it. requiredQty counts only
 * when overridden. The part is kept to the production BOM's own 60, as the
 * line becomes one at handover.
 */
const bomLine = z.object({
  id: draftText(100).optional(),
  component: draftText(60).default(''),
  itemId: draftText(100).default(''),
  colour: draftText(50)
    .nullable()
    .default(null)
    .transform((v) => v || null),
  departmentId: optionalLink,
  qtyPerPiece: z
    .number()
    .min(0, 'A quantity cannot be negative')
    .max(99999)
    .multipleOf(0.0001, 'Up to 4 decimal places')
    .default(0),
  wastagePct: z
    .number()
    .min(0, 'Wastage cannot be negative')
    .max(100, 'Wastage is at most 100%')
    .multipleOf(0.01, 'Up to 2 decimal places')
    .default(0),
  requiredQty: z
    .number()
    .min(0, 'A quantity cannot be negative')
    .max(999999)
    .multipleOf(0.001, 'Up to 3 decimal places')
    .default(0),
  requiredOverride: z.boolean().default(false),
  overrideReason: draftText(500).default(''),
  source: z
    .enum(SAMPLE_MATERIAL_SOURCES, {
      errorMap: () => ({ message: 'Say whether we buy it or the buyer sends it' }),
    })
    .default('PURCHASE'),
  estRate: z
    .number()
    .min(0, 'A rate cannot be negative')
    .max(999999)
    .multipleOf(0.0001, 'Up to 4 decimal places')
    .nullable()
    .default(null),
  remarks: draftText(500).default(''),
})
// One target per point per size: the matrix's points times the sizes made.
const measurementList = z
  .array(measurement)
  .max(
    SAMPLE_MEASURE_MAX_ENTRIES,
    `Up to ${SAMPLE_MEASURE_MAX_ENTRIES} measurement targets in one round (points × sizes). Use fewer points or sizes.`
  )
// The matrix's points, however many sizes each is measured in.
const pointsWithin = (list: Array<{ name: string }>) =>
  new Set(list.map((m) => m.name.trim().toLowerCase())).size <= SAMPLE_MEASURE_MAX_POINTS
const POINTS_LIMIT = `Up to ${SAMPLE_MEASURE_MAX_POINTS} measurement points in one round.`
// One row of the construction table (16 Dec 2026).
const constructionRow = z
  .object({
    area: draftText(60),
    seam: draftText(200),
    spi: z.number().int().min(0).max(30).nullable(),
    finish: draftText(200),
    notes: draftText(500),
  })
  .strict()
const specFields = {
  milestone: draftText(80),
  styleId: draftText(100),
  construction: draftText(4000),
  techPackRef: draftText(1000),
  patternRef: draftText(1000),
  constructionRows: z
    .array(constructionRow)
    .max(SAMPLE_CONSTRUCTION_MAX_ROWS, `Up to ${SAMPLE_CONSTRUCTION_MAX_ROWS} construction rows`),
  // The routing the route was filled from; checked against the masters at handover only.
  routeFrom: z.string().trim().max(100).nullable(),
  // The Masters BOMs the round's materials come from (16 Dec 2026, part 2).
  boms: z
    .array(
      z
        .object({
          bomId: z.string().trim().min(1).max(100),
          version: z.string().trim().max(20),
          colours: z.array(z.string().trim().max(60)).max(30),
        })
        .strict()
    )
    .max(30, 'Up to 30 BOMs in one round'),
  colours: z.array(colourRow).max(30, 'Up to 30 colours in one round'),
  measurements: measurementList.refine(pointsWithin, POINTS_LIMIT),
  route: z
    .array(routeStep)
    .max(
      SAMPLE_ROUTE_MAX_STEPS,
      `The making route can have up to ${SAMPLE_ROUTE_MAX_STEPS} steps.`
    ),
  materials: z.array(bomLine).max(100, 'Up to 100 material lines'),
  notes: draftText(4000),
}
export const sampleDraftSchema = z.object(specFields).strict()
export const sampleDraftPatchSchema = sampleDraftSchema.partial()
/**
 * A complete specification, for SAVE_SPEC and RELEASE: the same shape with the
 * round's own details filled in and every list started. What each row still
 * lacks, and how the rows fit together, is sampleSpecGaps (packages/shared),
 * the same list the screen shows before release.
 */
export const sampleSpecificationSchema = z
  .object({
    ...specFields,
    milestone: text(80),
    styleId: id,
    // How it is made is the table or these notes (sampleSpecGaps); the tech pack
    // reference is filled from the newest tech pack at release (16 Dec 2026).
    construction: draftText(4000).default(''),
    techPackRef: draftText(1000).default(''),
    patternRef: text(1000),
    constructionRows: specFields.constructionRows.default([]),
    routeFrom: specFields.routeFrom.default(null),
    boms: specFields.boms.default([]),
    colours: specFields.colours.min(1, 'Add at least one colour to make.'),
    measurements: measurementList
      .min(1, 'Add at least one measurement point.')
      .refine(pointsWithin, POINTS_LIMIT),
    route: specFields.route.min(
      SAMPLE_ROUTE_MIN_STEPS,
      'The making route needs at least two steps, starting with cutting.'
    ),
    // Lines may come from the round's BOMs (16 Dec 2026, part 2); sampleSpecGaps asks for them.
    materials: specFields.materials,
    notes: draftText(4000).default(''),
  })
  .strict()
export const createSampleSchema = z.object({
  clientKey: z.string().uuid(),
  title: text(150),
  customerId: id.nullable(),
  brandId: id,
  buyerRef: z.string().trim().max(150).default(''),
  owner: text(100),
  brief: text(4000),
  requiredAt: z.string().date().nullable(),
  buyerStyleRef: optionalText(100),
  season: optionalText(50),
  garmentCategory: optionalText(100),
})
export const updateSampleRequestSchema = createSampleSchema
  .omit({ clientKey: true })
  .extend({
    reason: text(500),
  })
  .strict()
export const sampleActionSchema = z.object({
  version: z.number().int().min(0),
  roundId: id.optional(),
  action: z.enum([
    'SAVE_DRAFT',
    'MAKE_SAMPLE_BOM',
    'UPDATE_REQUEST',
    'SAVE_SPEC',
    'RELEASE',
    'MATERIAL',
    'STEP_WORK',
    'STEP_SEND',
    'STEP_RECEIVE',
    'JOB_SEND',
    'JOB_RETURN',
    'STEP_LABOUR',
    'JOB_CHARGE',
    'MAKING_UNDO',
    'QC',
    'DISPATCH',
    'DISPATCH_CANCEL',
    'DECIDE',
    'DROP_COLOUR',
    'ADD_CHARGE',
    'REMOVE_CHARGE',
    'DISPATCH_CHARGE',
    'FINALISE_COST',
    'REOPEN_COST',
    'NEW_ROUND',
    'HANDOVER',
    'ACCEPT_HANDOVER',
    'CANCEL',
    'ATTACH',
    'DETACH',
    'CREATE_STYLE',
    'LINK_STYLE',
    'UPDATE_STYLE',
    'WAIVE_MATERIAL',
    'CLOSE_MATERIAL',
    'MAKE_TECH_PACK',
  ]),
  data: z.unknown(),
})
export const sampleMaterialSchema = z.object({
  materialId: id,
  kind: z.enum(['ISSUE', 'RETURN', 'USE', 'WASTE']),
  qty,
  reason: text(500),
  // The store it is issued from, needed at the first issue only: the line
  // keeps it, and every later issue and return goes through it.
  warehouseId: id.optional(),
})
/** Several material lines saved together, all or nothing: the round's issue, or what was used. */
export const sampleMaterialBatchSchema = z.object({
  version: z.number().int().min(0),
  roundId: id,
  lines: z
    .array(sampleMaterialSchema.omit({ reason: true }))
    .min(1, 'Fill in at least one line')
    // Each entry runs the whole single-line save: a sample BOM's use and waste fit well within it.
    .max(100, 'Save at most 100 entries at a time'),
  // One note for every line; each kind has its own when none is typed.
  note: z.string().trim().max(500).optional(),
})
/** Step done: everything waiting at a step of our own floor, worked and handed on, in one click. */
export const sampleStepDoneSchema = z.object({
  version: z.number().int().min(0),
  roundId: id,
  stageId: id,
})
/** A line not needed after all, or needed again (undo). */
export const sampleWaiveSchema = z
  .object({
    materialId: id,
    reason: z.string().trim().max(500).default(''),
    undo: z.boolean().default(false),
  })
  .strict()
  .refine((d) => d.undo || d.reason.length >= SAMPLE_REASON_MIN, {
    message: 'Say why this line is not needed — a few words is enough',
    path: ['reason'],
  })
/** Leftover material in a sample store closed out: used in the sample, or moved to a general store. */
export const sampleCloseOutSchema = z
  .object({
    itemId: id,
    warehouseId: id,
    qty,
    kind: z.enum(SAMPLE_CLOSEOUT_KINDS, {
      errorMap: () => ({ message: 'Say whether it was used in the sample or moved to a general store' }),
    }),
    toWarehouseId: id.nullable().optional(),
    reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500),
  })
  .strict()
  .refine((d) => d.kind !== 'MOVED' || !!d.toWarehouseId, {
    message: 'Pick the general store it goes to',
    path: ['toWarehouseId'],
  })
// ── Making, cell by cell (phase 5) ────────────────────────────────────────────
//
// A cell is one colour and size of the round's grid, named as the grid names
// it; the server matches the colour as the grid compares colours. Pieces are
// whole numbers. A date left out is today; the server refuses one still to come.
const pieces = z
  .number()
  .int('Pieces are whole numbers')
  .min(0, 'Pieces cannot be negative')
  .max(100000, 'That is more pieces than a sample has')
// As long as any round's colour may be: rounds of the first pilot took 100.
const cell = { colour: text(100), sizeId: id }
const qtyCell = z.object({ ...cell, qty: pieces }).strict()
const MAX_CELLS = 900
const qtyCells = z.array(qtyCell).min(1, 'Say how many pieces').max(MAX_CELLS)
const person = text(100)
const day = z.string().date('Give the date as a date').optional()
const note = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters`).default('')
/** Rupees, to the paisa. */
const money = z
  .number()
  .min(0, 'An amount cannot be negative')
  .max(SAMPLE_MONEY_MAX, 'That amount is too large')
  .multipleOf(0.01, 'Rupees to two places of paise')
/** Work at a step on our own floor: done and rejected, cell by cell. */
export const sampleWorkSchema = z
  .object({
    stageId: id,
    cells: z
      .array(z.object({ ...cell, done: pieces, rejected: pieces }).strict())
      .min(1, 'Say how many pieces')
      .max(MAX_CELLS),
    doneBy: person,
    workedOn: day,
    notes: note(1000),
  })
  .strict()
/** Done pieces handed on to the next step on our floor. */
export const sampleSendSchema = z
  .object({ fromStageId: id, cells: qtyCells, sentBy: person, sentOn: day, notes: note(500) })
  .strict()
/** Pieces counted in from the step before: a cell left out came to nothing. */
export const sampleReceiveSchema = z
  .object({
    transferId: id,
    cells: z.array(qtyCell).max(MAX_CELLS),
    receivedBy: person,
    receivedOn: day,
    shortReason: note(500),
  })
  .strict()
/** A line going out: its pieces and, when it has one, its value per piece. */
const sendCell = z.object({ ...cell, qty: pieces, value: money.optional() }).strict()
/** Pieces given to a step's outside unit on a job-work challan. */
export const sampleJobSendSchema = z
  .object({
    stageId: id,
    vendorId: id,
    cells: z.array(sendCell).min(1, 'Say how many pieces').max(MAX_CELLS),
    sentBy: person,
    sentOn: day,
    expectedBack: z.string().date('Give the date as a date').nullable().default(null),
    vehicleNo: note(30),
    // The dispatch details a Job Work Out challan carries.
    transporter: note(100),
    lrNumber: note(50),
    lrDate: z.string().date('Give the date as a date').nullable().default(null),
    eWayBillNo: note(30),
    eWayBillDate: z.string().date('Give the date as a date').nullable().default(null),
    declaredValue: money.nullable().default(null),
    notes: note(500),
  })
  .strict()
/** What came back on a challan, accepted and rejected, and what the unit charged. */
export const sampleJobReturnSchema = z
  .object({
    jobWorkId: id,
    cells: z
      .array(z.object({ ...cell, accepted: pieces, rejected: pieces }).strict())
      .min(1, 'Say how many pieces')
      .max(MAX_CELLS),
    receivedBy: person,
    receivedOn: day,
    theirChallanNo: note(50),
    // Their paperwork, as Job Work Out's Receive back asks it.
    theirChallanDate: z.string().date('Give the date as a date').nullable().default(null),
    noDocumentReason: note(300),
    vehicleNo: note(30),
    lrNumber: note(50),
    eWayBillNo: note(30),
    chargeAmount: money.default(0),
    notes: note(1000),
  })
  .strict()
// ── What a sample cost (phase 7) ──────────────────────────────────────────────
/** A cost besides material, labour and outside units: testing, pattern, a setup, a courier. */
export const sampleChargeSchema = z
  .object({
    /** The round it was for; none: the request as a whole. */
    roundId: id.nullable().default(null),
    kind: z.enum(SAMPLE_CHARGE_KINDS, {
      errorMap: () => ({ message: 'Say what the charge is for' }),
    }),
    description: text(300),
    amount: money.refine((v) => v > 0, 'Give the amount'),
    billRef: note(100),
    chargedOn: day,
  })
  .strict()
export const sampleChargeRemoveSchema = z
  .object({
    chargeId: id,
    reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500),
  })
  .strict()
/** What sending a challan cost, put right once the courier's bill is known. */
export const sampleDispatchChargeSchema = z
  .object({ dispatchId: id, courierCharge: money, reason: note(300) })
  .strict()
/** The costs finalised: the sheet as it stands, kept, and nothing that costs changes after. */
export const sampleFinaliseCostSchema = z.object({ notes: note(1000) }).strict()
export const sampleReopenCostSchema = z
  .object({ reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500) })
  .strict()
/** A unit's charge on one receipt, put right once its bill is known; the pieces stay as they are. */
export const sampleJobChargeSchema = z
  .object({ returnId: id, chargeAmount: money, reason: note(300) })
  .strict()
/** A step's labour, as the merchandiser has it (₹). */
export const sampleLabourSchema = z
  .object({ stageId: id, amount: money, note: note(300) })
  .strict()
/** A making record taken back: entered by mistake. */
export const sampleMakingUndoSchema = z
  .object({
    kind: z.enum(['WORK', 'TRANSFER', 'JOB_SEND', 'JOB_RETURN']),
    id,
    reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500),
  })
  .strict()
// ── QC, the buyer's samples and the buyer's word, colour by colour (phase 6) ──
/**
 * One inspection of the finished round: for each colour that finished
 * pieces, a reading for each point of each size it finished (in the
 * specification's order), and the pieces of each size that passed workmanship.
 */
export const sampleQcSchema = z
  .object({
    colours: z
      .array(
        z
          .object({
            colour: text(100),
            actuals: z
              .array(z.number().min(0, 'A reading cannot be negative').max(10000))
              .max(SAMPLE_MEASURE_MAX_ENTRIES, `Up to ${SAMPLE_MEASURE_MAX_ENTRIES} readings for one colour.`),
            cells: z.array(z.object({ sizeId: id, passed: pieces }).strict()).max(MAX_CELLS),
            notes: note(1000),
          })
          .strict()
      )
      // None only when nothing finished: the inspection then records that.
      .max(MAX_CELLS),
    notes: text(2000),
  })
  .strict()
/** Pieces that passed QC sent to the buyer on a Sample Delivery Challan. */
export const sampleDispatchSchema = z
  .object({
    cells: qtyCells,
    recipient: text(150),
    address: note(500),
    mode: z.enum(SAMPLE_DISPATCH_MODES, {
      errorMap: () => ({ message: 'Say how it goes: courier, by hand or transport' }),
    }),
    courier: note(100),
    awb: note(60),
    sentOn: day,
    returnable: z.boolean().default(false),
    expectedBack: z.string().date('Give the date as a date').nullable().default(null),
    declaredValue: money.nullable().default(null),
    courierCharge: money.default(0),
    notes: note(1000),
  })
  .strict()
  .refine((d) => d.mode !== 'COURIER' || !!d.courier, {
    message: 'Name the courier',
    path: ['courier'],
  })
  .refine((d) => d.returnable || !d.expectedBack, {
    message: 'A date to come back is for samples the buyer returns',
    path: ['expectedBack'],
  })
/** A colour not to go on with: not sent, or failed QC and not to be made again. */
export const sampleDropColourSchema = z
  .object({
    colour: text(100),
    reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500),
  })
  .strict()
/** A challan sent by mistake, before the buyer has decided on any of its colours. */
export const sampleDispatchCancelSchema = z
  .object({
    dispatchId: id,
    reason: z.string().trim().min(SAMPLE_REASON_MIN, 'Say why, in a few words').max(500),
  })
  .strict()
/** The buyer's word on one or more colours, with who said it and where. */
export const sampleDecisionSchema = z
  .object({
    buyerName: text(150),
    evidence: text(2000),
    colours: z
      .array(
        z
          .object({
            colour: text(100),
            result: z.enum(SAMPLE_DECISION_RESULTS),
            conditions: note(2000),
          })
          .strict()
      )
      .min(1, 'Record the buyer’s word on at least one colour')
      .max(200),
  })
  .strict()
/**
 * For each colour the buyer approved, the BOM it goes to production with: one
 * Masters has approved, or none to make a draft from the sample. The routing:
 * one of the style's, or none to make it from the sample's route.
 */
export const sampleHandoverSchema = z
  .object({
    boms: z
      .array(
        z
          .object({
            colour: z.string().trim().min(1, 'Name the colour').max(60),
            bomId: id.nullable(),
          })
          .strict()
      )
      .min(1, 'Say which BOM each approved colour goes to production with')
      .max(50),
    routingId: id.nullable(),
    notes: text(2000),
  })
  .strict()

// ── Files and the request's style ─────────────────────────────────────────────
export const sampleAttachmentKindSchema = z.enum(SAMPLE_ATTACHMENT_KINDS, {
  errorMap: () => ({
    message: 'Say what the file is: tech pack, pattern, photo, approval, dispatch slip or other',
  }),
})
/** Step one of a file: the link to send it to. Kind is optional so the shared file box can ask unchanged. */
export const sampleUploadUrlSchema = z.object({
  fileName: z.string().trim().min(1, 'The file needs a name').max(255),
  sizeBytes: z
    .number()
    .int()
    .positive('That file is empty')
    .max(MAX_FILE_BYTES, `Files have to be ${MAX_FILE_BYTES / 1024 / 1024}MB or smaller`),
  kind: sampleAttachmentKindSchema.optional(),
  roundId: id.nullable().optional(),
  // A tech pack version's PDF (15 Dec 2026): kept apart from the file limit,
  // and made after a handover too (the final production tech pack).
  forTechPack: z.boolean().optional(),
})
/** Step three: the file is in storage, so it is filed against the request. */
export const sampleAttachSchema = z
  .object({
    fileName: z.string().trim().min(1, 'The file needs a name').max(255),
    storagePath: z.string().min(1).max(1024),
    // One plain Files box (12 Dec 2026) sends no kind: kept as OTHER. Still taken when given.
    kind: sampleAttachmentKindSchema.default('OTHER'),
    roundId: id.nullable().optional(),
  })
  .strict()
export const sampleDetachSchema = z.object({ attachmentId: id, reason: text(500) }).strict()
export const sampleAttachmentListSchema = z.object({
  // 'none' lists only the files of the whole request.
  roundId: z.string().trim().max(100).optional(),
  kind: sampleAttachmentKindSchema.optional(),
})
// The same rules the Styles master has for colours: each once, however it is capitalised.
const styleColors = z
  .array(z.string().trim().min(1, 'A colour needs a name').max(50))
  .min(1, 'Add at least one colour')
  .max(30, 'A style can have up to 30 colours')
  .refine(
    (list) => new Set(list.map((c) => c.toLowerCase())).size === list.length,
    'A colour is listed twice. Each colour once, however it is capitalised.'
  )
/**
 * A sample's style is made on the Masters style form (14 Dec 2026): every
 * field that form saves, but never its code (the server's), its brand (the
 * request's) or its stage (in development until handover).
 */
const sampleStyleFields = createStyleSchema
  .omit({ code: true, brandId: true, brandType: true, techPackUrl: true, imageUrl: true, isActive: true })
  .extend({
    name: text(200),
    category: optionalText(100),
    sizeGroupId: id,
    colors: styleColors,
    season: optionalText(50),
  })
export const sampleCreateStyleSchema = sampleStyleFields
  .extend({ newRouting: newStyleRoutingSchema.optional() })
  .strict()
/** Null takes the style off the request, so a draft can move to another brand. */
export const sampleLinkStyleSchema = z.object({ styleId: id.nullable() }).strict()
export const sampleUpdateStyleSchema = sampleStyleFields
  .partial()
  .extend({ newRouting: newStyleRoutingSchema.optional() })
  .strict()
  .refine(
    (d) => Object.values(d).some((v) => v !== undefined),
    'Change at least one detail of the style'
  )

// ── The sample BOM's item picker ─────────────────────────────────────────────
export const sampleItemSearchSchema = z.object({
  q: z.string().trim().max(100, 'Keep the search to 100 characters').default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

// ── The tech pack form (owner, 15 Dec 2026) ─────────────────────────────────
// What the merchandiser types; materials, measurements and colours are the
// specification's and never sent. Blank boxes are allowed in a draft.
const tpText = (max = 500) => z.string().trim().max(max, `Keep this to ${max} characters`).default('')
const tpKey = z.string().trim().min(1).max(60)
/** A size on a garment, in cm: none, or above 0 and at most 500. */
const tpCm = z.number().positive('A size is above 0').max(500, 'A size is 500 cm at most').nullable()
const tpLabel = z.object({ placement: tpText(200), notes: tpText() }).strict()
export const techPackContentSchema = z
  .object({
    include: z.object(Object.fromEntries(TECH_PACK_SECTIONS.map((s) => [s, z.boolean().optional()]))).strict().default({}),
    cover: z
      .object({
        madeBy: tpText(120),
        description: tpText(1000),
        frontSketch: tpKey.nullable().default(null),
        backSketch: tpKey.nullable().default(null),
      })
      .strict(),
    sketches: z
      .array(
        z
          .object({
            key: tpKey,
            attachmentId: z.string().trim().min(1).max(100),
            view: z.enum(SKETCH_VIEWS),
            title: tpText(120),
            callouts: z
              .array(z.string().trim().max(200, 'Keep a note to 200 characters'))
              .max(TECH_PACK_MAX_CALLOUTS, `A sketch takes up to ${TECH_PACK_MAX_CALLOUTS} notes`),
          })
          .strict()
      )
      .max(TECH_PACK_MAX_SKETCHES, `A tech pack takes up to ${TECH_PACK_MAX_SKETCHES} sketches`),
    // Construction is the specification's table (16 Dec 2026), not kept with the tech pack.
    materials: z
      .array(
        z
          .object({
            lineId: z.string().trim().max(100),
            component: tpText(100),
            itemId: z.string().trim().max(100),
            colour: z.string().trim().max(60).nullable(),
            supplierRef: tpText(120),
            placement: tpText(200),
          })
          .strict()
      )
      .max(300),
    colourways: z
      .array(
        z
          .object({
            key: tpKey,
            component: tpText(100),
            cells: z.record(z.string().max(60), z.string().trim().max(120, 'Keep a colour to 120 characters')),
          })
          .strict()
      )
      .max(40, 'Up to 40 colourway rows'),
    // Stage 2 (15 Dec 2026). Left out by an older form: empty, as a new tech pack starts.
    artwork: z
      .array(
        z
          .object({
            key: tpKey,
            placement: tpText(120),
            technique: z.enum(ARTWORK_TECHNIQUES),
            widthCm: tpCm,
            heightCm: tpCm,
            colours: tpText(200),
            attachmentId: z.string().trim().min(1).max(100).nullable(),
            notes: tpText(),
          })
          .strict()
      )
      .max(TECH_PACK_MAX_ARTWORK, `A tech pack takes up to ${TECH_PACK_MAX_ARTWORK} artwork rows`)
      .default([]),
    labels: z
      .object({
        countryOfOrigin: tpText(60),
        mainLabel: tpLabel,
        sizeLabel: tpLabel,
        hangtag: tpLabel,
        priceTicket: tpLabel,
        folding: tpText(200),
        polybag: tpText(200),
        piecesPerPolybag: z.number().int('Pieces per polybag is a whole number').min(1).max(500, 'Up to 500 pieces per polybag').nullable(),
        cartonMarking: tpText(),
        ratio: z
          .record(z.string().max(100), z.number().int('A ratio is a whole number').min(0, 'A ratio cannot be below 0').max(999))
          .refine((r) => Object.keys(r).length <= 40, 'Up to 40 sizes in a ratio'),
      })
      .strict()
      .default(() => ({
        countryOfOrigin: 'India',
        mainLabel: { placement: '', notes: '' },
        sizeLabel: { placement: '', notes: '' },
        hangtag: { placement: '', notes: '' },
        priceTicket: { placement: '', notes: '' },
        folding: '',
        polybag: '',
        piecesPerPolybag: null,
        cartonMarking: '',
        ratio: {},
      })),
    revision: z.object({ changed: tpText(1000) }).strict().default({ changed: '' }),
    log: z
      .array(
        z
          .object({
            version: z.number().int().min(1),
            date: z.string().trim().max(10),
            revision: z.number().int().min(1),
            changed: tpText(1000),
            by: tpText(120),
          })
          .strict()
      )
      .max(200)
      .default([]),
    quality: z
      .object({
        shrinkagePct: z.number().min(0).max(100, 'Shrinkage is 100% at most').nullable(),
        colourFastness: tpText(60),
        aql: tpText(20),
        otherTests: tpText(),
        notes: tpText(),
      })
      .strict()
      .default({ shrinkagePct: null, colourFastness: '', aql: '2.5', otherTests: '', notes: '' }),
  })
  .strict()
/** Saving the tech pack's draft: `base` is when the draft was last read (null when there was none). */
export const techPackDraftSchema = z
  .object({ roundId: id, content: techPackContentSchema, base: z.string().datetime().nullable() })
  .strict()
/**
 * Fill from a read tech pack (LD-550): the sample's version the person saw, the
 * review rows they left ticked, and the tech pack form's state as their window
 * had it. `techPackBase` is the draft's time (null when there was none);
 * `techPackStart` is what a new draft starts from, used only when there is no draft.
 */
export const techPackFillSchema = z
  .object({
    version: z.number().int().min(0),
    ticked: z.array(z.string().max(80)).max(200),
    techPackBase: z.string().datetime().nullable(),
    techPackStart: techPackContentSchema.nullable(),
  })
  .strict()
/** The Masters checklist's ticks: kept on the read so the next person sees them. */
export const techPackChecklistSchema = z.object({ done: z.array(z.string().max(80)).max(200) }).strict()
/** Make PDF: the PDF is in storage; it becomes the next version, with the content and what was printed. */
export const makeTechPackSchema = z
  .object({
    storagePath: z.string().min(1).max(1024),
    fileName: z.string().trim().min(1, 'The file needs a name').max(255),
    // The number the browser printed on every page: refused if another version came first.
    version: z.number().int().min(1),
    content: techPackContentSchema,
    printed: z.record(z.string(), z.unknown()),
  })
  .strict()
