import { z } from 'zod'
import { countryCode } from '../lib/phone'
import { DOC_PREFIX_PATTERN, DOC_PREFIX_RULE } from '../lib/brandNumber'
import { isWashSymbol, sameGarment } from '@ld-erp/shared'
import { checkRegistration, fromGstin, stateName } from '../lib/gstStates'
import { RETURN_REASONS } from './purchase-return.schemas'
import { templateSchema } from '../services/sticker/captureFields'
import { isTimeZone } from '../services/sticker/floorDays'

// ─────────────────────────────────────────────────────────────
// Shared field helpers
// ─────────────────────────────────────────────────────────────

/**
 * Tax identifiers are always written in capitals, and people copy them out of
 * emails and certificates with stray spaces in them. Refusing a GSTIN because
 * it was typed in lower case, with nothing but "Invalid GSTIN" to explain it,
 * is a fault in the software rather than in what was typed — so they are
 * tidied up before they are checked.
 */
const tidyIdentifier = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/[\s-]/g, '').toUpperCase() : v),
    schema.optional().nullable(),
  )

/** 15-character GSTIN: 2 state digits, 10-char PAN, entity digit, 'Z', checksum. */
export const gstin = tidyIdentifier(
  z
    .string()
    .length(15, 'A GSTIN is exactly 15 characters — count what you have typed')
    .regex(
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
      'That is not a valid GSTIN. It runs: 2 digits for the state, then a 10-character PAN, then a digit, then Z, then one more character.',
    ),
)

export const pan = tidyIdentifier(
  z
    .string()
    .length(10, 'A PAN is exactly 10 characters')
    .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'A PAN runs: 5 letters, 4 digits, then 1 letter'),
)

const ifsc = tidyIdentifier(
  z
    .string()
    .length(11, 'An IFSC code is exactly 11 characters')
    .regex(
      /^[A-Z]{4}0[A-Z0-9]{6}$/,
      'An IFSC code runs: 4 letters for the bank, then a zero, then 6 more characters',
    ),
)

/** Indian mobile or landline, with optional +91 / 0 prefix and separators. */
const phone = z
  .string()
  .regex(
    /^(\+91[\s-]?)?[0-9][0-9\s-]{7,14}$/,
    'That does not look like a phone number. Ten digits, or +91 in front.',
  )
  .optional()
  .nullable()

/**
 * Zod's own wording for a bad choice is "Invalid enum value. Expected 'FABRIC' |
 * 'THREAD' | ...", which is the software talking to itself. This says what the
 * person actually needs to do.
 */
const pickOne = (what: string) => ({
  errorMap: () => ({ message: `Choose ${what} from the list` }),
})

const email = z
  .string()
  .email('That does not look like an email address')
  .optional()
  .nullable()
const pincode = z
  .string()
  .regex(/^[1-9][0-9]{5}$/, 'An Indian PIN code is 6 digits and does not start with 0')
  .optional()
  .nullable()

/**
 * Master codes are used in documents and URLs, so they are kept tight — but a
 * trailing space from a paste should not be treated as a mistake by the person
 * typing.
 */
const code = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
  z
    .string()
    .min(1, 'Code is required')
    .max(30)
    .regex(
      /^[A-Za-z0-9._/-]+$/,
      'A code can hold letters, numbers, dot, dash and slash — no spaces',
    ),
)

/**
 * Two-digit GST state code. This, not the state name, decides whether a sale is
 * taxed CGST+SGST or IGST, so it cannot be free text. Derived from the GSTIN
 * when one is given.
 */
export const stateCode = z
  .string()
  .regex(/^[0-9]{2}$/, 'A state code is the two digits your GSTIN starts with')
  .optional()
  .nullable()

const name = z.string().min(1, 'Name is required').max(200)
const optionalText = z.string().max(500).optional().nullable()

/** Money and quantity arrive as JSON numbers or strings; Prisma Decimal takes both. */
const decimal = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)])

/**
 * A quantity that has to be there: more than nought. A BOM line of -2 metres
 * saved at ₹-236 and was approved, and a line of 0 costs nothing and draws
 * nothing, so neither is a component.
 */
const positiveDecimal = z.union([
  z.number().positive('A quantity has to be more than nought'),
  z
    .string()
    .regex(/^\d+(\.\d+)?$/, 'A quantity has to be a number more than nought')
    .refine((v) => Number(v) > 0, 'A quantity has to be more than nought'),
])
const nonNegativeDecimal = z
  .union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d+)?$/)])
  .optional()
  .nullable()

const ItemTypeEnum = z.enum([
  'RAW_MATERIAL',
  'SEMI_FINISHED',
  'FINISHED_GOOD',
  'CONSUMABLE',
  'PACKING_MATERIAL',
  'TRIM',
  'FIXED_ASSET',
], pickOne('an item type'))
const CustomerTypeEnum = z.enum(['DOMESTIC', 'EXPORT', 'JOB_WORK', 'VHAGAR_DEALER'], pickOne('a customer type'))
const SupplierCategoryEnum = z.enum([
  'FABRIC',
  'THREAD',
  'BUTTON',
  'LINING',
  'LABEL',
  'PACKAGING',
  'TRIM',
  'TRANSPORT',
  'SERVICE',
  'OTHER',
], pickOne('what this supplier provides'))
const BrandTypeEnum = z.enum(['LD_COTTON_MILLS', 'VHAGAR', 'CUSTOM'], pickOne('a brand'))

/** Every master can be deactivated; only DELETE flips it implicitly. */
const isActive = z.boolean().optional()

// ─────────────────────────────────────────────────────────────
// Customer
// ─────────────────────────────────────────────────────────────

const customerFields = z.object({
  // Left out on a new record: the server makes one up. Still validated when
  // somebody does supply one, so an imported code cannot be malformed.
  code: code.optional(),
  name,
  type: CustomerTypeEnum,
  gstin,
  pan,
  phone,
  email,
  billingAddress: optionalText,
  billingCity: z.string().max(100).optional().nullable(),
  billingState: z.string().max(100).optional().nullable(),
  billingStateCode: stateCode,
  billingPincode: pincode,
  shippingAddress: optionalText,
  shippingCity: z.string().max(100).optional().nullable(),
  shippingState: z.string().max(100).optional().nullable(),
  shippingStateCode: stateCode,
  shippingPincode: pincode,
  shippingGstin: gstin,
  isGroupCompany: z.boolean().optional(),
  brokerId: z.string().optional().nullable(),
  brokeragePercent: z.number().min(0).max(100).optional().nullable(),
  creditLimit: nonNegativeDecimal,
  creditDays: z.number().int().min(0).max(365).optional(),
  paymentTerms: optionalText,
  bankName: z.string().max(150).optional().nullable(),
  bankAccount: z.string().max(30).optional().nullable(),
  bankIFSC: ifsc,
  isBlacklisted: z.boolean().optional(),
  notes: optionalText,
  isActive,
})

/*
 * A customer's GSTIN, state code and PAN have to agree, or every invoice to
 * them carries the wrong tax: GSTIN 27… with state code 24 used to save, and
 * was taxed as Gujarat. What the GSTIN already says is filled in when left
 * empty, and the state's name always comes from its code.
 */
type CustomerIn = z.infer<typeof customerFields>
const checkCustomer = (v: Partial<CustomerIn>, ctx: z.RefinementCtx) => {
  checkRegistration(
    { gstin: v.gstin, stateCode: v.billingStateCode, pan: v.pan },
    { stateCode: 'billingStateCode', pan: 'pan' },
    ctx,
  )
  checkRegistration(
    { gstin: v.shippingGstin, stateCode: v.shippingStateCode },
    { stateCode: 'shippingStateCode' },
    ctx,
  )
}
const fillCustomer = <T extends Partial<CustomerIn>>(v: T): T => {
  const billing = fromGstin(v.gstin)
  const shipping = fromGstin(v.shippingGstin)
  const out = { ...v }
  if (billing && !out.billingStateCode) out.billingStateCode = billing.stateCode
  if (billing && !out.pan) out.pan = billing.pan
  if (shipping && !out.shippingStateCode) out.shippingStateCode = shipping.stateCode
  if (out.billingStateCode) out.billingState = stateName(out.billingStateCode) ?? out.billingState
  if (out.shippingStateCode) out.shippingState = stateName(out.shippingStateCode) ?? out.shippingState
  return out
}
export const createCustomerSchema = customerFields.superRefine(checkCustomer).transform(fillCustomer)
export const updateCustomerSchema = customerFields.partial().superRefine(checkCustomer).transform(fillCustomer)

// ─────────────────────────────────────────────────────────────
// Supplier
// ─────────────────────────────────────────────────────────────

const supplierFields = z.object({
  // Left out on a new record: the server makes one up. Still validated when
  // somebody does supply one, so an imported code cannot be malformed.
  code: code.optional(),
  name,
  // Optional on the form and the import. Every supplier still has one (the
  // column is required), so a new one without it, or one whose category is
  // cleared, is Other. Left out of an edit, it stays as it was.
  category: z.preprocess((v) => (v === '' || v === null ? 'OTHER' : v), SupplierCategoryEnum).default('OTHER'),
  gstin,
  pan,
  phone,
  /** Who the mill deals with there; fills a purchase order's "Kind attention". */
  contactPerson: z.string().trim().max(100).optional().nullable(),
  email,
  address: optionalText,
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  stateCode,
  pincode,
  isMsme: z.boolean().optional(),
  msmeNumber: z.string().max(30).optional().nullable(),
  /** Micro or small decides the MSME payment cap (15 days, or 45 with a written agreement). */
  msmeCategory: z.enum(['MICRO', 'SMALL', 'MEDIUM']).optional().nullable(),
  msmeWrittenAgreement: z.boolean().optional(),
  /** An outside unit we pay for a process: offered on job work orders and challans. */
  isJobWorker: z.boolean().optional(),
  isGroupCompany: z.boolean().optional(),
  // The section their bills are usually deducted under. Null clears it.
  tdsSectionId: z.string().min(1).optional().nullable(),
  creditDays: z.number().int().min(0).max(365).optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  paymentTerms: optionalText,
  bankName: z.string().max(150).optional().nullable(),
  bankAccount: z.string().max(30).optional().nullable(),
  bankIFSC: ifsc,
  rating: z.number().int().min(1).max(5).optional().nullable(),
  isPreferred: z.boolean().optional(),
  notes: optionalText,
  isActive,
})

/** A supplier's GSTIN, state code and PAN agree, as a customer's must. */
type SupplierIn = z.infer<typeof supplierFields>
const checkSupplier = (v: Partial<SupplierIn>, ctx: z.RefinementCtx) =>
  checkRegistration({ gstin: v.gstin, stateCode: v.stateCode, pan: v.pan }, { stateCode: 'stateCode', pan: 'pan' }, ctx)
const fillSupplier = <T extends Partial<SupplierIn>>(v: T): T => {
  const reg = fromGstin(v.gstin)
  const out = { ...v }
  if (reg && !out.stateCode) out.stateCode = reg.stateCode
  if (reg && !out.pan) out.pan = reg.pan
  if (out.stateCode) out.state = stateName(out.stateCode) ?? out.state
  return out
}
export const createSupplierSchema = supplierFields.superRefine(checkSupplier).transform(fillSupplier)
export const updateSupplierSchema = supplierFields.partial().superRefine(checkSupplier).transform(fillSupplier)

// ─────────────────────────────────────────────────────────────
// Item
// ─────────────────────────────────────────────────────────────

export const createItemSchema = z
  .object({
    // Left out on a new record: the server makes one up. Still validated when
    // somebody does supply one, so an imported code cannot be malformed.
    code: code.optional(),
    name,
    description: optionalText,
    // Left out, it comes from the category (Masters → Items asks only for that).
    type: ItemTypeEnum.optional(),
    categoryId: z.string().min(1, 'Choose a category from the list'),
    uomId: z.string().min(1, 'Choose a unit — pieces, metres, kilograms and so on'),
    // The department that normally uses it. Optional; null clears it.
    departmentId: z.string().min(1).optional().nullable(),
    hsnCode: z
      .string()
      .regex(/^[0-9]{4,8}$/, 'An HSN code is 4 to 8 digits, nothing else')
      .optional()
      .nullable(),
    reorderLevel: nonNegativeDecimal,
    minStock: nonNegativeDecimal,
    maxStock: nonNegativeDecimal,
    standardRate: nonNegativeDecimal,
    // Its stickers: what one package is, and how much one sticker holds.
    // Empty falls back to the category and the unit.
    packType: z.preprocess(
      (v) => (v === '' ? null : v),
      z.enum(['BOX', 'ROLL', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER']).optional().nullable(),
    ),
    // That package as picked from Units of Measure ("Lump"); packType is worked out from it on save.
    packUnit: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(50).optional().nullable()),
    packQty: nonNegativeDecimal,
    // What one unit holds, printed on its stickers: a box of 144 pcs.
    contentQty: nonNegativeDecimal,
    contentUnit: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(20).optional().nullable()),
    // How many copies of each of its stickers print. Empty: as Sticker settings say.
    labelCopies: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(1, 'At least one copy').max(5, 'At most 5 copies').optional().nullable()),
    // Its own places after the point, when it differs from its unit's. Empty: the unit's.
    decimalPlaces: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(0).max(3).optional().nullable()),
    imageUrl: z.string().url().optional().nullable(),
    // Which garment this is, for a finished good. Shape only, here — whether
    // the colour is actually one of the style's own colours needs a database
    // lookup, so that lives in assertItemStyleColorValid instead.
    styleId: z.string().min(1, 'Choose a style').optional().nullable(),
    color: z.string().min(1, 'Choose a colour').max(50).optional().nullable(),
    // A fabric's design number (lib/fabric). Only for an item filed under Fabric.
    designNo: z.string().trim().max(40).optional().nullable(),
    // A packing item's own size, in inches (26 Dec 2026 audit). Only for an
    // item of type PACKING_MATERIAL; heightIn stays blank on a flat item.
    lengthIn: nonNegativeDecimal,
    widthIn: nonNegativeDecimal,
    heightIn: nonNegativeDecimal,
    // On an expense head: the TDS section a bill for it usually falls under.
    tdsSectionId: z.string().min(1).optional().nullable(),
    // A mould, die, printing screen or embroidery frame: sent for job work, no section 143 deadline (R11).
    isToolOrDie: z.boolean().optional(),
    // The colours and sizes ticked on the form, by parameter: made into its
    // variants once it is saved (lib/variants). Never a field of the item.
    variantValues: z.record(z.array(z.string().min(1)).max(200)).optional().nullable(),
    // The colour × size cells ticked on the form's matrix (2 Dec 2026), each
    // { parameterId: valueId }: exactly these are made, never every
    // combination of them. Never a field of the item either.
    variantCombinations: z.array(z.record(z.string().min(1))).max(2000).optional().nullable(),
    // Its variants unticked (off) or ticked again (on) on Edit, by id: switched, never removed.
    variantSwitch: z
      .object({ off: z.array(z.string().min(1)).max(2000).default([]), on: z.array(z.string().min(1)).max(2000).default([]) })
      .optional()
      .nullable(),
    // A colour or size given to the variants it has on Edit (2 Dec 2026: made by size only, now in colours too), { parameterId: valueId }.
    variantExtend: z.record(z.string().min(1)).optional().nullable(),
    // An item with stock of its own given colours on Edit (21 Dec 2026): the colour (and size) it
    // itself is, { parameterId: valueId }. It stays as it is, as that one, under a new item.
    variantAdopt: z.record(z.string().min(1)).optional().nullable(),
    // A finished good's colours (8 Dec 2026): its style's colours ticked, each made a variant of
    // the one item for the style. Never a field of the item.
    variantColours: z.array(z.string().trim().min(1).max(60)).max(100).optional().nullable(),
    isActive,
  })
  // One superRefine, not several chained refines: each .refine() wraps the
  // schema in another ZodEffects layer, and updateItemSchema below only
  // peels off one with .innerType() before calling .partial() — a second
  // wrapper would break that. All three cross-field rules live here instead.
  .superRefine((v, ctx) => {
    if (v.minStock != null && v.maxStock != null && Number(v.minStock) > Number(v.maxStock)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Minimum stock cannot exceed maximum stock',
        path: ['minStock'],
      })
    }
    if (v.type === 'FINISHED_GOOD' && !v.styleId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A finished good needs a style — pick which garment this is',
        path: ['styleId'],
      })
    }
    // With no type sent it comes from the category, and the save checks the
    // style against that. A colour on anything else is a fabric's or thread's
    // (lib/fabric), checked against its category when it is saved.
    if (v.type && v.type !== 'FINISHED_GOOD' && v.styleId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A style only applies to finished goods — clear it, or file the item under Finished Goods',
        path: ['styleId'],
      })
    }
  })

export const updateItemSchema = createItemSchema.innerType().partial()

// ─────────────────────────────────────────────────────────────
// Style
// ─────────────────────────────────────────────────────────────

// No `stage` here, on purpose: a style is made DEVELOPMENT only by sampling and
// becomes PRODUCTION only when its sample is handed over, so the Styles master
// can neither make nor promote one. Zod drops a stage sent in the body.
export const createStyleSchema = z.object({
  // Made by the server from brand, garment type and season (LD-SH-2606);
  // still accepted when given, as an import of existing styles does.
  code: code.optional(),
  name,
  season: z.string().max(50).optional().nullable(),
  // The brand from the Brands master; its kind sets brandType on save. A
  // brandType alone is still taken, from an import or an older screen.
  brandId: z.string().min(1).optional().nullable(),
  brandType: BrandTypeEnum.optional(),
  // The brand of ours its pieces are coded under (VHA-SH-2701-…), for a style
  // under a customer's brand; one of our own brands is its own. Empty: the
  // default (lib/productCode).
  inHouseBrandId: z.string().optional().nullable(),
  category: z.string().max(100).optional().nullable(),
  collarType: z.string().max(100).optional().nullable(),
  sleeveType: z.string().max(100).optional().nullable(),
  fit: z.string().max(100).optional().nullable(),
  fabricType: z.string().max(100).optional().nullable(),
  // The fabric item (Raw Materials → Fabric) it is made of; its name goes in fabricType.
  fabricItemId: z.string().min(1).optional().nullable(),
  gsm: z.number().int().min(1).max(2000).optional().nullable(),
  // The size run is a named master now, not a typed-in list. Free text let
  // "XL" and "xl" both exist and the quantities quietly stopped reconciling.
  sizeGroupId: z.string().min(1).optional().nullable(),
  // "White" and "white" were both accepted, and a BOM made for one could not
  // be found under the other.
  colors: z
    .array(z.string().trim().min(1).max(50))
    .default([])
    .refine(
      (list) => new Set(list.map((c) => c.toLowerCase())).size === list.length,
      'A colour is listed twice. Each colour once, however it is capitalised.',
    ),
  // A shared routing the style follows in place of its garment type's (2 Dec 2026). Empty: its garment type's.
  assignedRoutingId: z.string().min(1).optional().nullable(),
  techPackUrl: z.string().url().optional().nullable(),
  imageUrl: z.string().url().optional().nullable(),
  // The retail label: MRP inclusive of all taxes, what it is made of, and its
  // wash-care symbols.
  mrp: z.union([z.number().min(0).max(9_999_999), z.string().regex(/^\d+(\.\d+)?$/)]).optional().nullable(),
  composition: z.string().trim().max(100).optional().nullable(),
  // Names from Masters → Dropdown Lists → Wash care, checked on save (lib/washCare).
  washCare: z.array(z.string().trim().min(1).max(60)).max(20, 'Twenty wash care at most').default([]),
  isActive,
})
export const updateStyleSchema = createStyleSchema.partial()

// ─────────────────────────────────────────────────────────────
// BOM — header plus its component lines
// ─────────────────────────────────────────────────────────────

/**
 * A size that draws more or less cloth than the base size. Only the sizes that
 * actually differ are sent — everything else falls back to the line's own
 * quantity, which is what lets a style with no size run carry on unchanged.
 */
export const bomLineSizeSchema = z.object({
  sizeId: z.string().min(1, 'Pick a size'),
  qtyPerUnit: positiveDecimal,
})

/**
 * The most colours one BOM may be for (23 Dec 2026, the owner: a style with 61 colours, one BOM for all of them).
 * It was 60, so such a BOM could not be saved; a style itself has no limit.
 */
export const BOM_COLOURS_MAX = 300

export const bomLineSchema = z.object({
  componentItemId: z.string().min(1, 'Component item is required'),
  /**
   * Which part of the garment this goes into. The same self fabric appears
   * twice on a shirt BOM at two different wastages, and without a label the
   * second line looks like somebody added it by mistake.
   */
  component: z.string().max(60).optional().nullable(),
  /** The department that draws this from the store — Cutting, Stitching, Packing. */
  departmentId: z.string().optional().nullable(),
  qtyPerUnit: positiveDecimal,
  wastagePercent: z.number().min(0).max(100).optional(),
  unitCost: nonNegativeDecimal,
  notes: optionalText,
  sortOrder: z.number().int().min(0).optional(),
  sizes: z
    .array(bomLineSizeSchema)
    .optional()
    .refine((rows) => !rows || new Set(rows.map((r) => r.sizeId)).size === rows.length, {
      message: 'A size can only be given once on a component',
    }),
  /**
   * The BOM colours this line is for (21 Dec 2026). Left out or empty: every
   * colour — a common material, as every line was before. Checked against the
   * BOM's own colours when it is saved.
   */
  colors: z.array(z.string().trim().min(1).max(60)).max(BOM_COLOURS_MAX).optional(),
  /** The material on the BOM form this line belongs to: one material's colour lines share it. */
  materialGroup: z.string().trim().max(40).optional().nullable(),
  /** A colour's line on another colour's item, on purpose: a contrast (white collar on a navy shirt). */
  contrast: z.boolean().optional(),
  /** The stage that uses it (26 Dec 2026); none = the department's only, else last, stage on the routing. */
  stageOperationId: z.string().min(1).optional().nullable(),
  /** Must be issued before work is recorded at its stage; off for what the contractor brings himself. */
  mustIssue: z.boolean().optional(),
})

/**
 * One labour, job work or overhead row on a BOM's costing. Labour and job work
 * are always rupees for one piece — that is how a stitching or kaj rate is
 * quoted. An overhead can be either rupees or a percentage of material, labour
 * and job work together.
 */
export const bomCostLineSchema = z
  .object({
    kind: z.enum(['LABOUR', 'JOB_WORK', 'OVERHEAD']),
    name: z.string().trim().min(1, 'Name the cost, such as Stitching or Transport').max(60),
    departmentId: z.string().optional().nullable(),
    basis: z.enum(['PER_PIECE', 'PERCENT']).default('PER_PIECE'),
    value: z.number().min(0, 'A cost cannot be negative'),
    /** Job work (30 Dec 2026): the process sent out, from Masters → Processes. Rows typed before have none. */
    operationId: z.string().optional().nullable(),
    /** Job work: the job worker, a supplier marked Job worker. Optional: costed before one is chosen. */
    supplierId: z.string().optional().nullable(),
    /** Job work: the one row for every stage but our Final QC and Packing. */
    completeOutsource: z.boolean().optional().default(false),
  })
  .superRefine((row, ctx) => {
    if (row.completeOutsource && row.kind !== 'JOB_WORK') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['completeOutsource'], message: 'Only a job work row can be a complete outsource' })
    }
    if (row.kind !== 'OVERHEAD' && row.basis !== 'PER_PIECE') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['basis'],
        message: row.kind === 'JOB_WORK' ? 'Job work is typed in rupees for one piece' : 'Labour is typed in rupees for one piece',
      })
    }
    if (row.basis === 'PERCENT' && row.value > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'An overhead percentage cannot be more than 100',
      })
    }
  })

/**
 * The costing rows of one BOM. Job work goes out process by process, or all at once as one Complete outsource row —
 * never both, since a complete outsource already covers every process (30 Dec 2026, the owner).
 */
export const bomCostLinesSchema = z
  .array(bomCostLineSchema)
  .max(50)
  .superRefine((rows, ctx) => {
    const complete = rows.filter((r) => r.kind === 'JOB_WORK' && r.completeOutsource)
    if (complete.length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A BOM has one Complete outsource row at most' })
    } else if (complete.length === 1 && rows.some((r) => r.kind === 'JOB_WORK' && !r.completeOutsource)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Complete outsource already covers every process. Remove the other job work rows, or the Complete outsource row.',
      })
    }
  })

/**
 * Setting the price takes one of the two: a margin, which works the price out,
 * or a price typed straight in, which works the margin back from it. Margin is
 * a share of the selling price, so 100% would mean a cost of nothing.
 */
export const bomPriceSchema = z
  .object({
    marginPercent: z
      .number()
      .min(0, 'A margin cannot be negative. To sell below cost, type the price instead.')
      .lt(100, 'A margin must be under 100%')
      .optional(),
    sellingPrice: z.number().positive('Type a price above zero').optional(),
  })
  .refine((v) => (v.marginPercent === undefined) !== (v.sellingPrice === undefined), {
    message: 'Give either a margin or a selling price',
  })

/**
 * Price by colour (21 Dec 2026, the owner: one style price by default, a price
 * per colour when wanted): a colour-wise BOM's every colour, each with a margin
 * or a price, the same rule as one price.
 */
export const bomColourPriceSchema = z.object({
  byColour: z
    .array(
      z
        .object({
          colour: z.string().trim().min(1).max(60),
          marginPercent: z.number().min(0, 'A margin cannot be negative. To sell below cost, type the price instead.').lt(100, 'A margin must be under 100%').optional(),
          sellingPrice: z.number().positive('Type a price above zero').optional(),
        })
        .refine((v) => (v.marginPercent === undefined) !== (v.sellingPrice === undefined), { message: 'Give each colour a margin or a selling price' }),
    )
    .min(1)
    .max(BOM_COLOURS_MAX),
})

export const createBomSchema = z.object({
  copiedFromId: z.string().min(1).optional(),
  styleId: z.string().min(1, 'Style is required'),
  /**
   * One BOM per colour. Whether it is required depends on the style — one with
   * colours listed needs it — so that check lives in the route, not here.
   */
  color: z.string().trim().max(60).optional().nullable(),
  /** Every colour of the style this BOM is for (8 Dec 2026): one BOM for all of them. */
  colors: z.array(z.string().trim().min(1).max(60)).max(BOM_COLOURS_MAX).optional(),
  version: z.string().max(20).optional(),
  /** The routing that supplies the labour half of the cost. Optional. */
  routingId: z.string().optional().nullable(),
  /** The size the quantities on the lines are measured against. */
  baseSizeId: z.string().optional().nullable(),
  notes: optionalText,
  lines: z.array(bomLineSchema).min(1, 'A BOM needs at least one component'),
  /** Labour and overhead. Only someone who may approve masters can send these. */
  costLines: bomCostLinesSchema.optional(),
  isActive,
})

export const updateBomSchema = z.object({
  version: z.string().max(20).optional(),
  routingId: z.string().optional().nullable(),
  baseSizeId: z.string().optional().nullable(),
  notes: optionalText,
  lines: z.array(bomLineSchema).min(1).optional(),
  /** Left out, the BOM keeps the rows it has; sent, they replace them. */
  costLines: bomCostLinesSchema.optional(),
  /**
   * Every colour the BOM is for, the first first (21 Dec 2026, the owner: a
   * draft's colours can change). A draft only: an approved BOM changes on a
   * new version, as everything else on it does.
   */
  colors: z.array(z.string().trim().min(1).max(60)).max(BOM_COLOURS_MAX).optional(),
  isActive,
})

/**
 * Approving freezes a BOM, so a new version has to start life as a copy. If it
 * did not, the only way to change an approved costing would be to edit it in
 * place, which is exactly what the freeze exists to stop.
 */
export const copyBomSchema = z
  .object({
    version: z.string().trim().min(1, 'Give the copy a version, such as 1.1').max(20).optional(),
    /**
     * Copying to another colour is the usual way a new colourway's BOM is made:
     * the buttons, labels and packing carry over, and only the fabric changes.
     */
    color: z.string().trim().max(60).optional().nullable(),
  })
  .refine((v) => v.version !== undefined || v.color !== undefined, {
    message: 'Give the copy a new version, a different colour, or both',
  })

// ─────────────────────────────────────────────────────────────
// Warehouse / Department / Operation / Machine / UOM / Category
// ─────────────────────────────────────────────────────────────

export const createWarehouseSchema = z.object({
  companyId: z.string().min(1, 'Company is required'),
  // Left out on a new record: the server makes one up. Still validated when
  // somebody does supply one, so an imported code cannot be malformed.
  code: code.optional(),
  name,
  address: optionalText,
  isActive,
  /*
   * What the store is for: bulk stock, or material bought for samples, kept
   * apart from it. A sample store is offered only where sampling is switched
   * on, and a store cannot change over while it holds stock.
   */
  // A form that never showed the choice sends it blank: that leaves it as it is.
  purpose: z.preprocess(
    (v) => (v === '' || v === null ? undefined : v),
    z
      .enum(['GENERAL', 'SAMPLING'], {
        errorMap: () => ({ message: 'Say whether the store holds bulk stock or sample material' }),
      })
      .optional()
  ),
  /*
   * What kind of place it is, so its stock can be told apart: raw material,
   * finished goods, held for QC, rejected, scrap… A process floor is always
   * work in progress, and a sample store sample.
   */
  kind: z.preprocess(
    (v) => (v === '' || v === null ? undefined : v),
    z
      .enum(['GENERAL', 'RAW_MATERIAL', 'WIP', 'FINISHED_GOODS', 'QC_HOLD', 'REJECTED', 'SCRAP', 'JOB_WORK', 'TRANSIT', 'SAMPLE'], {
        errorMap: () => ({ message: 'Pick what kind of store it is' }),
      })
      .optional()
  ),
  /** The job worker a JOB_WORK store stands for: goods sent to them go here, and only here. */
  jobWorkerId: z.string().min(1).optional().nullable(),
  /** From our factory, for the e-way bill exemption. Blank counts as more than 50 km. */
  distanceKm: z.number().min(0, 'A distance cannot be negative').max(5000, 'That distance looks like a typo').optional().nullable(),
})
export const updateWarehouseSchema = createWarehouseSchema.partial()

/**
 * The accounts money leaves from — what a supplier payment calls "Paid
 * through". The mill's own vouchers name one on every payment that is not
 * cash, so the list has to be somewhere a person can add to.
 *
 * IFSC is eleven characters with a fixed shape: four letters, a zero, then
 * six of either. Wrong and the money does not move, so it is worth refusing
 * at the form rather than at the bank.
 */
export const createBankAccountSchema = z.object({
  accountName: name,
  bankName: z.string().min(1, 'Which bank it is with').max(120),
  accountNumber: z.string().min(1, 'The account number is required').max(30),
  ifscCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'An IFSC code looks like HDFC0001234'),
  branch: optionalText,
  accountType: z.enum(['CURRENT', 'SAVINGS', 'CC', 'OD']).optional(),
  openingBalance: z.coerce.number().optional(),
  isActive,
})
export const updateBankAccountSchema = createBankAccountSchema.partial()

export const createDepartmentSchema = z.object({
  companyId: z.string().min(1, 'Company is required'),
  // Made from the name when left out: "Printing QC" → PRIQC.
  code: code.optional(),
  name,
  isActive,
  /** The department it rolls up into as a cost centre: Line QC into Quality Control. Blank at the top. */
  parentId: z.preprocess((v) => (v === '' ? null : v), z.string().optional().nullable()),
})
export const updateDepartmentSchema = createDepartmentSchema.partial()

export const createOperationSchema = z.object({
  departmentId: z.string().min(1, 'Department is required'),
  code,
  name,
  /** Standard Minute Value — minutes one unit of this operation takes. */
  smv: nonNegativeDecimal,
  /** What an outside unit is paid per piece for this operation. */
  jobWorkRate: nonNegativeDecimal,
  /** Position in the default factory sequence, so pickers read in floor order. */
  sortOrder: z.number().int().min(0).max(999).optional(),
  /** What it does to the garment: cutting makes the pieces, a check passes or fails them. */
  kind: z.enum(['CUTTING', 'STITCHING', 'FINISHING', 'QC', 'PACKING', 'OTHER']).default('OTHER'),
  /** Where it is usually done; a routing step can say otherwise. */
  defaultExecution: z.enum(['IN_HOUSE', 'OUTSOURCED']).default('IN_HOUSE'),
  instructions: optionalText,
  isActive,
  // ── Job work defaults: what a new job work order for this process starts with ──
  /** The same item back one step on, or something else made from it by a yield. */
  jobWorkMode: z.enum(['SAME_ITEM', 'CONVERTS']).optional(),
  defaultRateBasis: z.enum(['PER_PIECE', 'PER_DOZEN', 'PER_METRE', 'PER_KG', 'LUMP_SUM', 'PER_1000_STITCHES']).optional(),
  /** Blank: the "Default process loss norm %" setting. */
  defaultLossNormPct: z.number().min(0, 'A loss norm cannot be below 0%').max(100, 'A loss norm cannot be above 100%').optional().nullable(),
  inspectionRequired: z.boolean().optional(),
  /** What the inspector checks, one short line each. */
  inspectionChecks: z.array(z.string().trim().min(1).max(60)).max(20, 'Keep the checklist to 20 checks').optional(),
  /** SAC on the job worker's bill; blank means 9988. */
  jobWorkSac: z.string().trim().regex(/^\d{4,8}$/, 'A SAC code is 4 to 8 digits').optional().nullable(),
  /** The expense head this process's job worker bills go to; blank means "Job Work Charges". */
  jobWorkExpenseItemId: z.string().min(1).optional().nullable(),
  /** The fields recorded at this process (docs/16 R31): washing's recipe, load no., shrinkage. Never the counts. */
  captureFields: templateSchema
    .nullish()
    .transform((v) => (v === null ? [] : v)),
  /** Bundles go through it in lots, a wash lot each (docs/16 R25). */
  worksInLots: z.boolean().optional(),
  /** Days a bundle normally spends here on our floor: the Turnaround report's norm. Blank: the days-held setting. */
  normalTurnaroundDays: z.number().int('Whole days').min(0, 'A turnaround cannot be less than nothing').max(365, 'At most a year').optional().nullable(),
})
export const updateOperationSchema = createOperationSchema.partial()

/**
 * A line of the job work rate card (docs/15): what a process pays, for any
 * job worker or one, for any goods or one style or category, from a date.
 * A new order takes the most specific line in force (services/jobWork/rates.ts).
 */
const jobWorkRateFields = z.object({
  operationId: z.string().min(1, 'Pick the process'),
  /** Blank: any job worker. */
  jobWorkerId: z.string().min(1).optional().nullable(),
  styleId: z.string().min(1).optional().nullable(),
  itemCategoryId: z.string().min(1).optional().nullable(),
  basis: z.enum(['PER_PIECE', 'PER_DOZEN', 'PER_METRE', 'PER_KG', 'LUMP_SUM', 'PER_1000_STITCHES'], { errorMap: () => ({ message: 'Say how the rate is counted' }) }),
  rate: z.number({ invalid_type_error: 'The rate has to be a number' }).positive('A rate is more than zero').max(999_999, 'That rate looks like a typo'),
  lossNormPct: z.number().min(0, 'A loss norm cannot be below 0%').max(100, 'A loss norm cannot be above 100%').optional().nullable(),
  turnaroundDays: z.number().int().min(0).max(365, 'Turnaround is at most 365 days').optional().nullable(),
  effectiveFrom: z.coerce.date({ errorMap: () => ({ message: 'Say from when the rate applies' }) }),
  effectiveTo: z.coerce.date().optional().nullable(),
  isActive,
  /**
   * Another line for the same process, job worker and goods is in force on
   * these days: end it the day before this one starts, and save this one.
   * Not stored.
   */
  endPrevious: z.boolean().optional(),
})
type RateLine = Partial<z.infer<typeof jobWorkRateFields>>
const checkRateLine = (l: RateLine, ctx: z.RefinementCtx) => {
  if (l.styleId && l.itemCategoryId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['itemCategoryId'], message: 'A rate is for one style or one category, not both. Leave one blank.' })
  }
  if (l.effectiveFrom && l.effectiveTo && l.effectiveTo < l.effectiveFrom) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['effectiveTo'], message: 'It cannot end before it starts.' })
  }
}
export const createJobWorkRateSchema = jobWorkRateFields.superRefine(checkRateLine)
export const updateJobWorkRateSchema = jobWorkRateFields.partial().superRefine(checkRateLine)

export const createMachineSchema = z.object({
  machineNo: code,
  name,
  type: z.string().min(1, 'Machine type is required').max(50),
  brand: z.string().max(100).optional().nullable(),
  model: z.string().max(100).optional().nullable(),
  departmentId: z.string().min(1, 'Department is required'),
  purchaseDate: z.coerce.date().optional().nullable(),
  warrantyExpiry: z.coerce.date().optional().nullable(),
  amcStart: z.coerce.date().optional().nullable(),
  amcEnd: z.coerce.date().optional().nullable(),
  status: z.enum(['OPERATIONAL', 'IDLE', 'UNDER_MAINTENANCE', 'BREAKDOWN', 'RETIRED']).optional(),
  isActive,
})
export const updateMachineSchema = createMachineSchema.partial()

// Trimmed, so " mtr" cannot slip past the duplicate check as a unit of its own.
export const createUomSchema = z.object({
  name: z.string().trim().min(1, 'Unit name is required').max(50),
  // Optional: left empty on a new unit, the name is used (see the uoms route).
  // Emptied on an edit, the symbol it had is kept.
  symbol: z
    .string()
    .trim()
    .max(20)
    .optional()
    .transform((v) => v || undefined),
  // Places after the point a quantity in this unit may carry: 0 = whole numbers only.
  decimalPlaces: z.coerce.number().int().min(0, 'Choose how quantities are counted').max(3).optional(),
  isActive,
})
export const updateUomSchema = createUomSchema.partial()

/**
 * An HSN (goods) or SAC (services) code and the GST it carries.
 *
 * Only the total rate is taken; the CGST / SGST / IGST split follows from it
 * and the state, so the three can never disagree. A price slab is both of
 * `priceLimit` and `rateAbove` or neither — one without the other means
 * nothing.
 */
const gstPercent = z.coerce
  .number({ invalid_type_error: 'The GST rate has to be a number' })
  .min(0, 'A GST rate cannot be negative')
  .max(40, 'No GST rate is above 40%')

const hsnFields = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[0-9]{4,8}$/, 'An HSN or SAC code is 4 to 8 digits, nothing else'),
  description: z.string().trim().min(2, 'Say what the code covers').max(300),
  kind: z.enum(['GOODS', 'SERVICES']).default('GOODS'),
  gstRate: gstPercent,
  priceLimit: z.coerce.number().positive('The price limit has to be more than nought').optional().nullable(),
  rateAbove: gstPercent.optional().nullable(),
  effectiveFrom: z.coerce.date().optional().nullable(),
  notes: optionalText,
  isActive,
})

const slabBothOrNeither = (v: { priceLimit?: number | null; rateAbove?: number | null }, ctx: z.RefinementCtx) => {
  const hasLimit = v.priceLimit != null
  const hasRate = v.rateAbove != null
  if (hasLimit !== hasRate) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasLimit ? 'rateAbove' : 'priceLimit'],
      message: 'A price slab needs both the price per piece and the rate above it',
    })
  }
}

export const createHsnCodeSchema = hsnFields.superRefine(slabBothOrNeither)
export const updateHsnCodeSchema = hsnFields.partial().superRefine(slabBothOrNeither)

// ─── Dropdown Lists ─────────────────────────────────────────────────────────

/**
 * The lists Masters → Dropdown Lists keeps: return reasons, what a style is
 * picked out by (2 Dec 2026) — garment type, collar, sleeve and fit — and
 * its wash care (5 Dec 2026), each with the symbol its retail tag prints.
 * City and State (19 Dec 2026) pick a party's city and state from here
 * instead of each being typed afresh on every supplier, customer and agent.
 */
// OVERHEAD (22 Dec 2026): the names a BOM's overheads are picked from.
export const DROPDOWN_LISTS = ['RETURN_REASON', 'GARMENT_TYPE', 'COLLAR_TYPE', 'SLEEVE_TYPE', 'FIT', 'WASH_CARE', 'CITY', 'STATE', 'OVERHEAD'] as const

const dropdownFields = z.object({
  // Defaults to the only list there is, so a form that does not ask still
  // files the value in the right place.
  list: z.enum(DROPDOWN_LISTS).default('RETURN_REASON'),
  label: z
    .string()
    .trim()
    .min(2, 'Give it a name')
    .max(60, 'Keep the name under 60 characters')
    // One space between words: "Slim  fit" is kept as "Slim fit".
    .transform((v) => v.replace(/\s+/g, ' ')),
  behavesAs: z.string().trim().optional().nullable(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
})

/** A return reason has to say which built-in one it works like. */
const worksLikeBuiltIn = (
  d: { list?: string; behavesAs?: string | null },
  ctx: z.RefinementCtx,
  creating: boolean
) => {
  const list = d.list ?? 'RETURN_REASON'
  // A garment type's short code (behavesAs): two or three letters, the SH in LD-SH-2606.
  if (list === 'GARMENT_TYPE') {
    if (d.behavesAs && !/^[A-Za-z]{2,3}$/.test(d.behavesAs.trim())) {
      ctx.addIssue({ code: 'custom', path: ['behavesAs'], message: 'The short code is 2 or 3 letters: SH, TR, KUR' })
    }
    return
  }
  // A wash care's symbol (behavesAs): one of the standard set, or none — it prints as words.
  if (list === 'WASH_CARE') {
    if (d.behavesAs && d.behavesAs.trim() && !isWashSymbol(d.behavesAs.trim())) {
      ctx.addIssue({ code: 'custom', path: ['behavesAs'], message: 'Pick one of the symbols, or No symbol.' })
    }
    return
  }
  if (list !== 'RETURN_REASON') return
  if (d.behavesAs === undefined && !creating) return
  if (!d.behavesAs || !(RETURN_REASONS as readonly string[]).includes(d.behavesAs)) {
    ctx.addIssue({
      code: 'custom',
      path: ['behavesAs'],
      message: 'Pick which reason it works like — it decides what happens to stock and the debit note',
    })
  }
}

export const createDropdownValueSchema = dropdownFields.superRefine((d, ctx) =>
  worksLikeBuiltIn(d, ctx, true)
)
export const updateDropdownValueSchema = dropdownFields
  .partial()
  .superRefine((d, ctx) => worksLikeBuiltIn(d, ctx, false))

/**
 * A measurement point's name (Masters → Measurement Parameters, 15 Dec 2026),
 * as the master and a sample's "+ New point" both take it: one space between
 * words, as long as the sample's Point box allows.
 */
export const measurementPointName = z
  .string()
  .trim()
  .min(2, 'Give the point a name, such as Chest ½')
  .max(100, 'Keep the point’s name under 100 characters')
  .transform((v) => v.replace(/\s+/g, ' '))
/** Plus or minus, in the point's unit; empty is no default. */
export const measurementTolerance = z.preprocess(
  (v) => (v === '' ? null : v),
  z
    .number()
    .min(0, 'The tolerance cannot be below 0')
    .max(100, 'Keep the tolerance to 100 or less')
    // Near enough to a whole number of hundredths: 1.1 × 100 is 110.00000000000001 to a computer.
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Give the tolerance to 2 decimals at most')
    .nullable()
    .optional()
)
export const measurementUnit = z.enum(['cm', 'in'], { message: 'The unit is cm or inch' })
const measurementParameterFields = z.object({
  name: measurementPointName,
  // Garment types it is for, as Dropdown Lists spells them; none = every garment.
  garmentTypes: z
    .array(z.string().trim().max(100))
    .max(30, 'A point can be for up to 30 garment types')
    .transform((list) =>
      list.filter(Boolean).filter((g, i, all) => all.findIndex((x) => sameGarment(x, g)) === i)
    )
    .default([]),
  tolerance: measurementTolerance,
  unit: measurementUnit.default('cm'),
  howToMeasure: z
    .string()
    .trim()
    .max(300, 'Keep how to measure under 300 characters')
    .transform((v) => v || null)
    .nullable()
    .optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
})
export const createMeasurementParameterSchema = measurementParameterFields
export const updateMeasurementParameterSchema = measurementParameterFields.partial()

export const createItemCategorySchema = z.object({
  name,
  parentId: z.string().optional().nullable(),
  // The department a new item in this category starts with. Null clears it.
  departmentId: z.string().min(1).optional().nullable(),
  // Stock of these items is kept as labelled packages with QR stickers, and
  // what one package usually is. A sub-category follows its main category.
  trackPackages: z.boolean().optional(),
  // "Keep tracking after issue" (docs/16 R2): a package stays alive on the floor
  // after a requisition issue, roll by roll, until it is laid, returned or wasted.
  trackOnFloor: z.boolean().optional(),
  // How its stock is handed over on a requisition: typed (stickers taken oldest first) or each sticker scanned.
  issueMode: z.enum(['QUANTITY', 'SCAN']).optional(),
  packType: z.enum(['BOX', 'ROLL', 'CARTON', 'BAG', 'BUNDLE', 'PACKET', 'OTHER']).optional().nullable(),
  // That package as picked from Units of Measure ("Lump"); packType is worked out from it on save.
  packUnit: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(50).optional().nullable()),
  // Which tab of Items & Products a main category is under. A sub-category
  // takes its main category's, whatever is sent.
  itemGroup: z.enum(['RAW_MATERIALS', 'SEMI_FINISHED', 'FINISHED_GOODS', 'FIXED_ASSETS', 'EXPENSES']).optional(),
  // The HSN code an item made under it takes when nothing more particular is
  // given (an opening stock sheet, say). Its GST comes from the HSN list.
  hsnCode: z
    .string()
    .trim()
    .max(12)
    .regex(/^[0-9]*$/, 'An HSN code is digits only')
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  isActive,
})
export const updateItemCategorySchema = createItemCategorySchema.partial()

export const createBrandSchema = z.object({
  companyId: z.string().min(1, 'Company is required'),
  name,
  /** Short and unique (LD, ST, VH); made from the name when left out. New style codes start with it. */
  code: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v === '' || /^[A-Z0-9]{1,8}$/.test(v), 'A brand code is up to 8 letters or digits')
    .optional()
    .nullable(),
  /** What its sales orders, quotations and MOs are numbered under (LDC-2627-0001). The code when left out. */
  docPrefix: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v === '' || DOC_PREFIX_PATTERN.test(v), DOC_PREFIX_RULE)
    .optional()
    .nullable(),
  type: BrandTypeEnum,
  description: optionalText,
  logoUrl: z.string().url().optional().nullable(),
  isActive,
  /** The own brand B2B and job work are booked under. Only one. */
  isDefault: z.boolean().optional(),
  /** Where its finished goods come in by default. */
  defaultWarehouseId: z.string().optional().nullable(),
  /** The name its profit centre goes by in Accounts ("LD Cotton Mills — B2B & Job Work"). Not a brand column. */
  profitCentreName: z.string().trim().max(60).optional().nullable(),
})
export const updateBrandSchema = createBrandSchema.partial()

export const updateCompanySchema = z.object({
  name: name.optional(),
  legalName: z.string().max(200).optional().nullable(),
  /** "Manufacturer of: Fancy Fabrics" under the name on the tax invoice (28 Nov 2026). */
  manufacturerOf: z.string().trim().max(120).optional().nullable(),
  address: optionalText,
  /** The head office, when it is not the works. */
  address2: optionalText,
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  stateCode,
  pincode,
  gstin,
  pan,
  /** Needed on TDS challans and to issue Form 16A. */
  tan: z
    .string()
    .regex(/^[A-Z]{4}[0-9]{5}[A-Z]$/, 'Invalid TAN')
    .optional()
    .nullable(),
  msmeNumber: z.string().max(30).optional().nullable(),
  phone,
  email,
  website: z.string().url().optional().nullable(),
  logoUrl: z.string().url().optional().nullable(),
  // Retail labels: the GS1 company prefix their barcodes are built from, and
  // the legal lines a retail label carries.
  gs1Prefix: z
    .string()
    .trim()
    .regex(/^\d{7,10}$/, 'A GS1 company prefix is 7 to 10 digits, as on the GS1 India certificate')
    .optional()
    .nullable(),
  countryOfOrigin: z.string().trim().max(60).optional().nullable(),
  customerCare: z.string().trim().max(200).optional().nullable(),
  // Where new QR codes point: <address>/s/<code> (docs/16 §9). An https web
  // address and nothing after it, kept as its origin ("https://host").
  stickerLinkAddress: z
    .string()
    .trim()
    .max(200)
    .refine((v) => {
      try {
        const u = new URL(v)
        return u.protocol === 'https:' && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username && !u.password
      } catch {
        return false
      }
    }, 'Enter the web address only, starting https:// — for example https://stickers.yourcompany.com, with nothing after it')
    .transform((v) => new URL(v).origin)
    .optional()
    .nullable(),
  /** Sent with a changed sticker link address once the person has seen the warning. Not stored. */
  confirmStickerLinkChange: z.boolean().optional(),
  // The country a phone typed without its code belongs to (+91), for contractors' sign-in phones (docs/16 §5.2).
  phoneCountryCode: z
    .string()
    .trim()
    .max(8)
    .refine((v) => v === '' || countryCode(v) !== null, 'Enter the country code as + and up to 4 numbers, for example +91')
    .transform((v) => countryCode(v))
    .optional()
    .nullable(),
  // The time zone the floor's days are counted in: a paper card's work date, late entries (docs/16 §22.3).
  timeZone: z
    .string()
    .trim()
    .max(64)
    .refine((v) => v === '' || isTimeZone(v), 'Pick the time zone from the list')
    .transform((v) => v || null)
    .optional()
    .nullable(),
  currentFY: z
    .string()
    .regex(/^\d{4}$/, 'Financial year token looks like 2425')
    .optional()
    .nullable(),
  fyStartMonth: z.number().int().min(1).max(12).optional(),
  booksStartDate: z.coerce.date().optional().nullable(),
})

// ─────────────────────────────────────────────────────────────
// Shop floor and commercial masters
// ─────────────────────────────────────────────────────────────

export const createSizeGroupSchema = z.object({
  name,
  gender: z.enum(['MALE', 'FEMALE', 'UNISEX']).optional().nullable(),
  isActive,
})
export const updateSizeGroupSchema = createSizeGroupSchema.partial()

export const createSizeSchema = z.object({
  sizeGroupId: z.string().min(1, 'Pick a size run'),
  code: z.string().min(1, 'Code is required').max(20),
  label: z.string().min(1, 'Label is required').max(40),
  sequence: z.number().int().min(0).max(999).default(0),
})
export const updateSizeSchema = createSizeSchema.partial()

/**
 * A size run and its sizes, saved together from the one form. The sizes come
 * in the order they go across a cutting sheet; a row with an id is a size kept.
 */
export const sizeRunSchema = createSizeGroupSchema.extend({
  sizes: z
    .array(
      z.object({
        id: z.string().min(1).optional().nullable(),
        code: z.string().trim().min(1, 'Every size needs a code').max(20),
        label: z.string().trim().max(40).optional().nullable(),
      }),
    )
    .min(1, 'Add at least one size')
    .max(60),
})

export const createWorkstationSchema = z
  .object({
    // Left out on a new record: the server makes one up. Still validated when
    // somebody does supply one, so an imported code cannot be malformed.
    code: code.optional(),
    name,
    departmentId: z.string().min(1, 'Pick the process this belongs to'),
    /** The one process it does (Cutting Table 3 → Cutting); empty for any of its department's. */
    operationId: z.string().min(1).optional().nullable(),
    type: z.enum(['IN_HOUSE', 'JOB_WORK']).default('IN_HOUSE'),
    supplierId: z.string().optional().nullable(),
    capacityPerDay: z.number().int().min(0).max(1000000).optional().nullable(),
    address: optionalText,
    contactPerson: z.string().max(120).optional().nullable(),
    phone,
    isActive,
  })
  // An outside unit that is not linked to a supplier can never be paid, which
  // is the whole reason for recording it.
  .refine((v) => v.type !== 'JOB_WORK' || Boolean(v.supplierId), {
    message: 'A job-work unit must be linked to the supplier you pay for it',
    path: ['supplierId'],
  })

export const updateWorkstationSchema = z.object({
  code: code.optional(),
  name: name.optional(),
  departmentId: z.string().min(1).optional(),
  operationId: z.string().min(1).optional().nullable(),
  type: z.enum(['IN_HOUSE', 'JOB_WORK']).optional(),
  supplierId: z.string().optional().nullable(),
  capacityPerDay: z.number().int().min(0).max(1000000).optional().nullable(),
  address: optionalText,
  contactPerson: z.string().max(120).optional().nullable(),
  phone,
  isActive,
})

// ─────────────────────────────────────────────────────────────
// Contractor — who does a process on the floor, paid by the piece
// ─────────────────────────────────────────────────────────────

const contractorFields = z.object({
  // Made by the server (CON-001) when left out.
  code: code.optional(),
  name,
  /** Every process they take on: cutting, or stitching and kaj button. */
  operationIds: z.array(z.string().min(1)).min(1, 'Pick at least one process they do').max(50),
  phone,
  ratePerPiece: z.number().min(0).max(100000).optional().nullable(),
  notes: optionalText,
  isActive,
})
export const createContractorSchema = contractorFields
export const updateContractorSchema = contractorFields.partial()

/**
 * A transporter (5 Dec 2026): who brings goods in, picked on Job Work In's
 * Transport. Its GSTIN, or the transporter ID an e-way bill asks for when it
 * is not registered (TRANSIN): 15 letters and digits either way.
 */
const transporterFields = z.object({
  // Left out on a new record: the server makes one up (TRN-001).
  code: code.optional(),
  name,
  gstin: tidyIdentifier(
    z
      .string()
      .length(15, 'A GSTIN or transporter ID is exactly 15 characters — count what you have typed')
      .regex(/^[0-9A-Z]{15}$/, 'A GSTIN or transporter ID is letters and digits only'),
  ),
  contactPerson: z.string().max(120).optional().nullable(),
  phone,
  notes: optionalText,
  isActive,
})
export const createTransporterSchema = transporterFields
export const updateTransporterSchema = transporterFields.partial()

/** A salesperson (9 Dec 2026): who takes an order, picked on a quotation and sales order. */
const salespersonFields = z.object({
  // Left out on a new record: the server makes one up (SP-001).
  code: code.optional(),
  name,
  phone,
  email,
  notes: optionalText,
  isActive,
})
export const createSalespersonSchema = salespersonFields
export const updateSalespersonSchema = salespersonFields.partial()

/**
 * An employee as Masters → Employees asks for it (24 Dec 2026, the owner: "make Issued by a dropdown, from a
 * list under Masters"): who hands floor pieces over and who counts them in, picked on the floor's windows
 * instead of typed each time. The table is the one HR will use; its pay and bank fields are left to HR.
 */
const employeeFields = z.object({
  // Left out on a new record: the server makes one up (EMP-001).
  employeeCode: z.string().trim().max(30).optional(),
  name,
  departmentId: z.string().min(1, 'Pick the department'),
  designation: z.string().trim().max(100).optional().nullable(),
  phone,
  isActive,
})
export const createEmployeeSchema = employeeFields
export const updateEmployeeSchema = employeeFields.partial()

/**
 * A loss reason (docs/16 R33, R34): why fabric or pieces were lost, damaged,
 * rejected or short, and who bears it. Recorded only: no money moves from it.
 */
const lossReasonFields = z.object({
  name,
  paidBy: z.enum(['SUPPLIER', 'CONTRACTOR', 'VENDOR', 'US'], { errorMap: () => ({ message: 'Say who bears it' }) }),
  appliesTo: z.enum(['FABRIC', 'PIECES', 'BOTH']).default('BOTH'),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive,
})
export const createLossReasonSchema = lossReasonFields
export const updateLossReasonSchema = lossReasonFields.partial()

const brokerFields = z.object({
  // Left out on a new record: the server makes one up. Still validated when
  // somebody does supply one, so an imported code cannot be malformed.
  code: code.optional(),
  name,
  phone,
  email,
  gstin,
  pan,
  address: optionalText,
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  stateCode,
  brokeragePercent: z.number().min(0).max(100).default(0),
  tdsSection: z.string().max(10).optional().nullable(),
  tdsRate: z.number().min(0).max(100).optional().nullable(),
  notes: optionalText,
  isActive,
})

/*
 * An agent's GSTIN, state code and PAN agree, as a customer's and a
 * supplier's must: the commission bill they raise is taxed by that state,
 * and TDS is deducted against that PAN.
 */
type BrokerIn = z.infer<typeof brokerFields>
const checkBroker = (v: Partial<BrokerIn>, ctx: z.RefinementCtx) =>
  checkRegistration({ gstin: v.gstin, stateCode: v.stateCode, pan: v.pan }, { stateCode: 'stateCode', pan: 'pan' }, ctx)
const fillBroker = <T extends Partial<BrokerIn>>(v: T): T => {
  const reg = fromGstin(v.gstin)
  const out = { ...v }
  if (reg && !out.stateCode) out.stateCode = reg.stateCode
  if (reg && !out.pan) out.pan = reg.pan
  if (out.stateCode) out.state = stateName(out.stateCode) ?? out.state
  return out
}
export const createBrokerSchema = brokerFields.superRefine(checkBroker).transform(fillBroker)
export const updateBrokerSchema = brokerFields.partial().superRefine(checkBroker).transform(fillBroker)

export const createChargeTypeSchema = z.object({
  name,
  /*
   * The GST charged on this charge — 5% on dyeing, 18% on freight.
   *
   * It is not how big the charge is. The amount is typed in on each order,
   * the way the mill's old system worked: only the tax is worked out for you.
   */
  defaultGstRate: z.number().min(0).max(100).default(0),
  /*
   * What this charge usually comes to as a share of the order.
   *
   * A different thing entirely from the rate above, and the two are easy to
   * confuse because they are both percentages and are often the same number:
   * this one is how big the charge is, that one is the tax on it.
   *
   * Nothing applies it on its own. A charge is still typed in on every order,
   * because what a transporter asks for is agreed on a call and not derived
   * from anything. This is only the figure the percentage helper on the
   * purchase order opens at, so the usual rate takes one press instead of a
   * calculator. 0 means nobody has set one, and the helper opens on the GST
   * rate instead — which is at least the number printed on the row.
   */
  percentOfValue: z.number().min(0).max(100).default(0),
  /*
   * How a sales document takes this charge unless its row says otherwise:
   * the figure typed already includes GST (the GST inside it is worked out
   * and reported, nothing is added on top), GST is added on top, or there is
   * no GST at all (outside the taxable value). Inclusive and no-GST both leave
   * the figure as typed, but only an inclusive charge carries GST to report.
   */
  taxTreatment: z.enum(['INCLUSIVE', 'EXCLUSIVE', 'NON_TAXABLE']).default('EXCLUSIVE'),
  /*
   * On a sale, taxed at the goods' rate: billed with the goods it is part of
   * what they are sold for (CGST Act s.15(2)(c)). Off: a supply of its own,
   * at the GST rate above.
   */
  followsGoodsRate: z.boolean().default(false),
  /*
   * How a purchase order or bill starts this charge's GST, unless the row is
   * changed there: an HSN / SAC code, a rate typed by hand, or not
   * applicable — see PurchaseOrderCharge.gstMode, which every row starts at.
   *
   * The form hides it unless the charge is used on purchases, and a hidden box
   * is sent as null: that starts it at "a % I set" (and drops any usual SAC)
   * rather than refusing the save (11 Dec 2026). Blank while shown is refused.
   */
  defaultGstMode: z.preprocess((v) => (v === null ? undefined : v), z.enum(['HSN', 'MANUAL', 'NONE', 'INHERIT']).default('MANUAL')),
  /*
   * The HSN / SAC code a purchase row starts with when defaultGstMode is HSN.
   * Checked against the master in the route's beforeSave, where the two
   * fields can be read together even on an edit that sends only one of them.
   */
  defaultHsnCodeId: z.string().min(1).optional().nullable(),
  salesHsnCodeId: z.string().min(1).optional().nullable(),
  purchaseTaxTreatment: z.enum(['INCLUSIVE', 'EXCLUSIVE']).default('EXCLUSIVE'),
  salesGstApplicability: z.enum(['APPLICABLE', 'NONE']).default('APPLICABLE'),
  purchaseGstApplicability: z.enum(['APPLICABLE', 'NONE']).default('APPLICABLE'),
  salesTaxCategory: z.enum(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST', 'UNSPECIFIED']).default('TAXABLE'),
  purchaseTaxCategory: z.enum(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST', 'UNSPECIFIED']).default('TAXABLE'),
  taxReviewRequired: z.boolean().default(false),
  applyOnSale: z.boolean().default(true),
  applyOnPurchase: z.boolean().default(false),
  isActive,
})
export const updateChargeTypeSchema = createChargeTypeSchema.partial()

// ─────────────────────────────────────────────────────────────
// Routing — the ordered path a garment takes through the factory
// ─────────────────────────────────────────────────────────────

export const routingStepSchema = z.object({
  sequence: z.number().int().min(1).max(200),
  operationId: z.string().min(1, 'Pick a process'),
  departmentId: z.string().min(1, 'Pick a department'),
  workstationId: z.string().optional().nullable(),
  /** The contractor who normally does it: one who does this process. */
  contractorId: z.string().min(1).optional().nullable(),
  smv: z.number().min(0).max(999).optional().nullable(),
  ratePerPiece: z.number().min(0).max(100000).optional().nullable(),
  isQcStep: z.boolean().default(false),
  /** Done on our floor, or given to an outside unit. */
  execution: z.enum(['IN_HOUSE', 'OUTSOURCED']).default('IN_HOUSE'),
  /** Who may leave it out of an order's route. Never, unless marked otherwise (9 Nov 2026). */
  skip: z.enum(['OPTIONAL', 'WITH_APPROVAL', 'NEVER']).default('NEVER'),
  instructions: optionalText,
})

const routingFields = z.object({
  /** Made by the API from the style when left out, which the form now always does. */
  code: code.optional(),
  name,
  /** For one style; or, with `category`, every style filed under it; with neither, any style. */
  styleId: z.string().optional().nullable(),
  category: z.string().trim().max(60).optional().nullable(),
  /** The fabric it is cut from: a fabric item, from GET /masters/routings/fabrics. */
  fabricItemId: z.string().optional().nullable(),
  notes: optionalText,
  isActive,
  steps: z
    .array(routingStepSchema)
    .min(1, 'A routing needs at least one step')
    .max(200, 'A routing can contain up to 200 steps')
    // Two steps at the same position have no defined order, and the database
    // rejects it anyway — catching it here gives a readable message.
    .refine((steps) => new Set(steps.map((s) => s.sequence)).size === steps.length, {
      message: 'Two steps cannot share the same position',
    }),
})

const oneTarget = (v: { styleId?: string | null; category?: string | null }) => !(v.styleId && v.category?.trim())
const oneTargetIssue = { message: 'A routing is for one style or for a category, not both', path: ['category'] }

export const createRoutingSchema = routingFields.extend({
  creationKey: z.string().uuid().optional(),
  copiedFromId: z.string().min(1).optional(),
  copiedFromVersion: z.number().int().positive().optional(),
  copiedFromUpdatedAt: z.string().datetime().optional(),
}).refine(oneTarget, oneTargetIssue)

/**
 * A routing made on the New Style form (8 Dec 2026), sent with the style. It
 * is saved with the style or not at all: nothing reaches Routing Masters until
 * the style is saved. `forThisStyle`: for the style being made, whose id it
 * takes once the style has one. A sample's style form sends it too (14 Dec 2026).
 */
export const newStyleRoutingSchema = createRoutingSchema.innerType().extend({ forThisStyle: z.boolean().optional() })

export const routingSimilaritySchema = routingFields.pick({ styleId: true, category: true, fabricItemId: true })
  .extend({ steps: z.array(routingStepSchema).max(200).default([]), excludeId: z.string().optional() })
  .refine(oneTarget, oneTargetIssue)

export const updateRoutingSchema = routingFields
  .partial()
  .extend({ isLocked: z.boolean().optional() })
  .refine(oneTarget, oneTargetIssue)
