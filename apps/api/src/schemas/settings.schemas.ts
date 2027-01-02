import { z } from 'zod'

/**
 * Settings validation.
 *
 * The preference catalogue below is deliberately short. Absolute ERP asks
 * around forty preference questions, most of them belonging to a construction
 * or projects business, and the handful that matter to a garment unit are lost
 * among them. Only preferences the ERP actually reads are listed here, so a
 * switch on this screen always changes something.
 */

// ── Users ────────────────────────────────────────────────────────────────────

const password = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(72, 'Passwords longer than 72 characters are truncated by bcrypt')
  .regex(/[A-Za-z]/, 'Include at least one letter')
  .regex(/[0-9]/, 'Include at least one number')

const blankToNull = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (v === '' ? null : v), schema.nullable().optional())

export const createUserSchema = z.object({
  name: z.string().min(2, 'Name is required').max(120),
  email: z.string().email('That does not look like an email address').toLowerCase(),
  password,
  roleId: z.string().min(1, 'Pick a role'),
  phone: blankToNull(z.string().max(20)),
  employeeCode: blankToNull(z.string().max(30)),
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).default('ACTIVE'),
})

export const updateUserSchema = createUserSchema.omit({ password: true }).partial()

export const resetPasswordSchema = z.object({ password })

export const changeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: password,
})

// ── Roles ────────────────────────────────────────────────────────────────────

/** "masters:create" for a whole module, "purchase.orders:create" for one screen. */
const permissionKey = z
  .string()
  .regex(/^[a-z]+(\.[a-z-]+)?:[a-z]+$/, 'Permissions look like "sales:create" or "purchase.orders:create"')

export const createRoleSchema = z.object({
  name: z.string().min(2, 'Name is required').max(60),
  description: blankToNull(z.string().max(200)),
  permissions: z.array(permissionKey).default([]),
})

export const updateRoleSchema = createRoleSchema.partial()

// ── Number series ────────────────────────────────────────────────────────────

/**
 * Rule 46(b) of the CGST Rules: a document number may be at most sixteen
 * characters and may contain only letters, numerals, hyphen and slash. A full
 * stop, an underscore or a space makes the invoice non-compliant, so none of
 * them may be typed into a prefix or chosen as a separator.
 */
const numberSeriesFields = z.object({
  docType: z
    .string()
    .min(1, 'Document type is required')
    .max(10)
    .regex(/^[A-Za-z]+$/, 'Letters only')
    .transform((v) => v.toUpperCase()),
  prefix: z
    .string()
    .min(1, 'Prefix is required')
    .max(12)
    .regex(/^[A-Za-z0-9/-]+$/, 'Only letters, numbers, hyphen and slash are allowed'),
  separator: z.enum(['-', '/', '']).default('-'),
  // Either the short token (2627) or the written form (2026-27).
  financialYear: z
    .string()
    .regex(/^(\d{4}|\d{4}-\d{2})$/, 'Financial year looks like 2627 or 2026-27'),
  padding: z.number().int().min(1).max(8).default(4),
  isActive: z.boolean().default(true),
})

/**
 * The pieces are each valid on their own; what matters is the number they add
 * up to. Checked here so the mistake surfaces while it is being typed rather
 * than when the first invoice is raised.
 */
function assertFitsLegalLength(
  s: { prefix?: string; financialYear?: string; padding?: number; separator?: string },
  ctx: z.RefinementCtx,
  fallback?: { prefix: string; financialYear: string; padding: number; separator: string },
) {
  const prefix = s.prefix ?? fallback?.prefix
  const fy = s.financialYear ?? fallback?.financialYear
  const padding = s.padding ?? fallback?.padding
  const separator = s.separator ?? fallback?.separator ?? '-'
  if (prefix == null || fy == null || padding == null) return

  const sample = [prefix, fy, '9'.repeat(padding)].join(separator)
  if (sample.length > 16) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['prefix'],
      message: `That would produce "${sample}" — ${sample.length} characters. The law allows 16. Shorten the prefix.`,
    })
  }
}

export const createNumberSeriesSchema = numberSeriesFields.superRefine((s, ctx) =>
  assertFitsLegalLength(s, ctx),
)

/**
 * The document type and financial year identify the series, and the counter is
 * only ever moved by the ERP itself — letting either be edited would produce
 * duplicate document numbers.
 */
export const updateNumberSeriesSchema = numberSeriesFields
  .omit({ docType: true, financialYear: true })
  .partial()

// ── Tax rates ────────────────────────────────────────────────────────────────

export const createTaxRateSchema = z.object({
  name: z.string().min(1, 'Name is required').max(40),
  rate: z.number().min(0, 'Cannot be negative').max(100, 'Cannot exceed 100%'),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
})

export const updateTaxRateSchema = createTaxRateSchema.partial()

// ── TDS sections ─────────────────────────────────────────────────────────────

const tdsPercent = z.number().min(0, 'Cannot be negative').max(100, 'Cannot exceed 100%')
const tdsLimit = z.number().min(0, 'Cannot be negative').max(1e10).optional().nullable()

/**
 * The rate and limits from a date onwards. The law changes them from a date,
 * so a change is a new row with its own start — never an edit to the old one,
 * which would re-price every bill booked under it.
 */
export const tdsRateSchema = z.object({
  effectiveFrom: z.coerce.date({ errorMap: () => ({ message: 'Give the date this rate starts' }) }),
  rate: tdsPercent,
  noPanRate: tdsPercent.optional().nullable(),
  singleLimit: tdsLimit,
  yearlyLimit: tdsLimit,
})

export const createTdsSectionSchema = z.object({
  section: z.string().min(1, 'Section is required').max(20),
  label: z.string().min(1, 'Label is required').max(80),
  rate: tdsPercent,
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  /** When the first rate starts. Left out, it starts today. */
  effectiveFrom: z.coerce.date().optional(),
  noPanRate: tdsPercent.optional().nullable(),
  singleLimit: tdsLimit,
  yearlyLimit: tdsLimit,
})

/** Name and status only — the rate changes through its history. */
export const updateTdsSectionSchema = z.object({
  section: z.string().min(1, 'Section is required').max(20).optional(),
  label: z.string().min(1, 'Label is required').max(80).optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
})

// ── Preferences ──────────────────────────────────────────────────────────────

export interface PreferenceDefinition {
  key: string
  label: string
  help: string
  group: string
  /** 'expenseHead': one of Masters → Expense Heads, by id ('' for none); the screen lists them. */
  type: 'boolean' | 'select' | 'number' | 'expenseHead' | 'ledger'
  default: boolean | string | number
  options?: { value: string; label: string }[]
  min?: number
  max?: number
  /** The number box's step, for a setting kept in decimals (0.05 m). Whole numbers when left out. */
  step?: number
  /** Where in the ERP the setting takes effect, shown beside the control. */
  affects: string
}

export const PREFERENCES: PreferenceDefinition[] = [
  {
    key: 'rowsPerPage',
    label: 'Rows per page',
    help: 'How many records a list shows before it pages.',
    group: 'Lists and screens',
    type: 'select',
    default: '25',
    options: [
      { value: '10', label: '10' },
      { value: '25', label: '25' },
      { value: '50', label: '50' },
      { value: '100', label: '100' },
    ],
    affects: 'Every list screen',
  },
  {
    key: 'dateFormat',
    label: 'Date format',
    help: 'How dates are written throughout the ERP.',
    group: 'Lists and screens',
    type: 'select',
    default: 'DD-MMM-YYYY',
    options: [
      { value: 'DD-MMM-YYYY', label: '24-Aug-2026' },
      { value: 'DD/MM/YYYY', label: '24/08/2026' },
      { value: 'YYYY-MM-DD', label: '2026-08-24' },
    ],
    affects: 'Dates on every screen',
  },
  {
    key: 'lowStockBufferPercent',
    label: 'Warn before stock reaches the reorder level',
    help: 'Flag an item once it comes within this percentage of its reorder level, so there is time to buy.',
    group: 'Stock',
    type: 'number',
    default: 0,
    min: 0,
    max: 100,
    affects: 'Dashboard low-stock alerts',
  },
  {
    key: 'qcInDailyProduction',
    label: 'Quality check on daily production',
    help: 'Turn this off if the line records output without a per-day QC entry.',
    group: 'Production',
    type: 'boolean',
    default: true,
    affects: 'Production menu and QC entries',
  },
  {
    key: 'approvalUrgentAfterDays',
    label: 'Mark an approval urgent after',
    help: 'Days a document may wait for sign-off before the dashboard calls it urgent.',
    group: 'Approvals',
    type: 'number',
    default: 2,
    min: 1,
    max: 30,
    affects: 'Dashboard pending approvals',
  },
  {
    key: 'jobWorkLossNormPct',
    label: 'Default process loss norm %',
    help: 'What a job work order allows the job worker to lose in the process (end bits, shrinkage) when neither the rate card nor the process says. Loss above it is recovered by debit note.',
    group: 'Job work',
    type: 'number',
    default: 1,
    min: 0,
    max: 100,
    affects: 'New job work orders',
  },
  {
    key: 'stickerLineageDepth',
    label: 'How far back and forward a sticker’s history reaches',
    help: 'Steps followed from a sticker to where it came from and where it went: roll, lay, bundle, garment… Raise it only if a long chain is cut short.',
    group: 'Stickers and floor',
    type: 'number',
    default: 12,
    min: 2,
    max: 50,
    affects: 'Sticker page and Track & trace',
  },
  {
    key: 'stickerCountInToleranceM',
    label: 'Count-in difference accepted, in metres',
    help: 'A roll counted in this much over or under what was sent is accepted as it is, without holding the difference to be settled. 0 holds every difference.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0,
    min: 0,
    max: 10,
    step: 0.01,
    affects: 'Counting in a roll',
  },
  {
    key: 'stickerCountInTolerancePct',
    label: 'Count-in difference accepted, as % of what was sent',
    help: 'The same, as a share of what was sent. A difference within either figure is accepted.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0,
    min: 0,
    max: 10,
    step: 0.1,
    affects: 'Counting in a roll',
  },
  {
    key: 'stickerLayTolerance',
    label: 'A roll on a lay balances within (metres)',
    help: 'Used + end-bit + damaged + short must come to what the cutter held of the roll, within this much. Otherwise the lay is refused, with the sum.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0.05,
    min: 0,
    max: 2,
    step: 0.01,
    affects: 'Lay entry with rolls',
  },
  {
    key: 'stickerEndAllowanceCm',
    label: 'End allowance per ply (cm)',
    help: 'Cloth lost at the two ends of each ply, added to the marker length when a roll’s used metres are worked out.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0,
    min: 0,
    max: 50,
    step: 0.5,
    affects: 'Lay entry with rolls',
  },
  {
    key: 'stickerEndBitWasteM',
    label: 'An end-bit may be declared waste below (metres)',
    help: 'An end-bit shorter than this can be declared waste by whoever holds it. A longer one needs somebody who approves stickers.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0.5,
    min: 0,
    max: 10,
    step: 0.1,
    affects: 'Declare waste on a roll',
  },
  {
    key: 'contractorPinLength',
    label: "Numbers in a contractor's PIN",
    help: 'How many numbers a contractor types to sign in on a phone, with the phone number. A new PIN must have exactly this many.',
    group: 'Stickers and floor',
    type: 'number',
    default: 6,
    min: 4,
    max: 8,
    affects: 'Contractor sign-in',
  },
  {
    key: 'contractorPinTries',
    label: 'Wrong PINs before a contractor login is locked',
    help: 'After this many wrong PINs in a row the login is locked for the minutes below. Setting a new PIN unlocks it at once.',
    group: 'Stickers and floor',
    type: 'number',
    default: 5,
    min: 3,
    max: 10,
    affects: 'Contractor sign-in',
  },
  {
    key: 'contractorPinLockMinutes',
    label: 'Minutes a locked contractor login waits',
    help: 'How long a contractor login stays locked after too many wrong PINs.',
    group: 'Stickers and floor',
    type: 'number',
    default: 15,
    min: 1,
    max: 1440,
    affects: 'Contractor sign-in',
  },
  {
    key: 'stickerDaysHeldOld',
    label: 'Days held before a sticker shows as old',
    help: 'A roll or bundle with somebody for longer than this is marked on My Work, so it is not forgotten.',
    group: 'Stickers and floor',
    type: 'number',
    default: 7,
    min: 1,
    max: 90,
    affects: 'My Work',
  },
  {
    key: 'stickerStandardBundleQty',
    label: 'Standard bundle quantity (pieces)',
    help: 'Receive cut starts with this many in Pieces per bundle, and ties the good pieces of each size into bundles of it, the last one smaller: 25 pieces at 10 are 10 + 10 + 5. Whoever receives can change it for one receipt. 0 = the box starts empty and is filled in on each receipt.',
    group: 'Stickers and floor',
    type: 'number',
    default: 0,
    min: 0,
    max: 1000,
    affects: 'Receive cut',
  },
  {
    key: 'stickerSmallLastBundle',
    label: 'Smallest last bundle (pieces)',
    help: 'A last bundle of this many pieces or fewer is added to the bundle before it: 23 pieces at 10 a bundle are 10 + 13. Not used when it is half of the pieces per bundle or more. 0 = never.',
    group: 'Stickers and floor',
    type: 'number',
    default: 3,
    min: 0,
    max: 100,
    affects: 'Receive cut',
  },
  {
    key: 'stickerFabricOverBomPct',
    label: 'Fabric use above the BOM: warn over (%)',
    help: 'Receive cut warns when the metres used per piece are more than this much above the BOM’s figure. It never stops the save.',
    group: 'Stickers and floor',
    type: 'number',
    default: 3,
    min: 0,
    max: 100,
    step: 0.5,
    affects: 'Receive cut',
  },
  {
    key: 'stickerBundlesOneRoll',
    label: 'Bundles keep to one roll',
    help: 'On: a bundle never takes plies from two rolls, so every panel in it has one shade. Off: a bundle may span rolls, and is linked to each with its plies.',
    group: 'Stickers and floor',
    type: 'boolean',
    default: true,
    affects: 'Lay entry with rolls',
  },
  // Paper cards (docs/16 §22), owner's defaults of 12 Dec 2026 until he answers.
  {
    key: 'cardSecondLanguage',
    label: 'Second language on work cards',
    help: 'Printed under the English on work cards and lay sheets: the column heads and the boxes to fill in. Reason names stay as in Masters → Loss Reasons. Leave it at None until a native speaker has checked the words of that language; they are all in one file, card-words.json, and are corrected there.',
    group: 'Paper cards',
    type: 'select',
    default: 'none',
    options: [
      { value: 'none', label: 'None' },
      { value: 'hi', label: 'Hindi' },
      { value: 'mr', label: 'Marathi' },
      { value: 'gu', label: 'Gujarati' },
    ],
    affects: 'Work card and lay sheet prints',
  },
  {
    key: 'cardShowPieceRate',
    label: 'Show the piece rate on work cards',
    help: "On: the work card prints the step's rate per piece beside the contractor's name.",
    group: 'Paper cards',
    type: 'boolean',
    default: false,
    affects: 'Work card print',
  },
  {
    key: 'cardLateEntryDays',
    label: 'Days before a card entry needs approval',
    help: "A card entered more than this many days after the date written on it waits for a production manager's approval before it counts.",
    group: 'Paper cards',
    type: 'number',
    default: 3,
    min: 0,
    max: 60,
    affects: 'Enter from card',
  },
  {
    key: 'cardPhotoOnDifference',
    label: 'Photo required when a card shows a difference',
    help: 'On: a card whose figures differ from the office count, or with pieces damaged, short or over, is saved only with a photo of it.',
    group: 'Paper cards',
    type: 'boolean',
    default: false,
    affects: 'Enter from card',
  },
  {
    key: 'cardOpenAlertDays',
    label: 'Days before an open card is flagged',
    help: 'A work card with bundles still out at its step for longer than this is marked late on the open-cards report.',
    group: 'Paper cards',
    type: 'number',
    default: 3,
    min: 1,
    max: 60,
    affects: 'Open cards report',
  },
  {
    key: 'jobWorkOverSendPct',
    label: 'Over-send allowed on an order %',
    help: 'How much more than an order line plans may go out on its challans. Beyond it, the challan waits for a manager to approve before the goods leave.',
    group: 'Job work',
    type: 'number',
    default: 0,
    min: 0,
    max: 100,
    affects: 'Send out',
  },
  // Wastage allowed at settle (owner, 2 Jan 2027): copied onto each job work order as it is made, so a change here
  // never alters an order already made. A BOM line that carries its own waste gets 0 on the order.
  {
    key: 'jobWorkWastageFabricPct',
    label: 'Wastage allowed on fabric %',
    help: 'Copied onto each new job work order for fabric whose BOM line carries no waste of its own (a BOM line with waste gets 0). Changing it never changes an order already made.',
    group: 'Job work',
    type: 'number',
    default: 0,
    min: 0,
    max: 100,
    step: 0.1,
    affects: 'Job work orders, Settle',
  },
  {
    key: 'jobWorkWastageTrimsPct',
    label: 'Wastage allowed on trims %',
    help: 'Copied onto each new job work order for trims, thread and labels whose BOM line carries no waste of its own. Changing it never changes an order already made.',
    group: 'Job work',
    type: 'number',
    default: 0,
    min: 0,
    max: 100,
    step: 0.1,
    affects: 'Job work orders, Settle',
  },
  {
    key: 'jobWorkProcessLossPct',
    label: 'Process loss allowed on a fabric process %',
    help: 'Dyeing, printing: the loss in metres allowed on the fabric sent, copied onto each new fabric process order. Changing it never changes an order already made.',
    group: 'Job work',
    type: 'number',
    default: 0,
    min: 0,
    max: 100,
    step: 0.1,
    affects: 'Job work orders, Settle',
  },
  {
    key: 'jobWorkEWayLimit',
    label: 'E-way bill limit within our state (₹)',
    help: 'Job work to a unit in our own state needs an e-way bill above this consignment value. Going to another state always needs one, whatever the value.',
    group: 'Job work',
    type: 'number',
    default: 100000,
    min: 0,
    max: 10000000,
    affects: 'Send out, and the e-way bill line on the challan',
  },
  {
    key: 'jobWorkEWayExemptKm',
    label: 'E-way exemption: hank, yarn, fabric and garments within (km)',
    help: 'Within our state, job work in hank, yarn, fabric or garments to a unit this close needs no e-way bill. A unit store with no distance counts as further.',
    group: 'Job work',
    type: 'number',
    default: 50,
    min: 0,
    max: 1000,
    affects: 'Send out, and the e-way bill line on the challan',
  },
  {
    key: 'jobWorkEWayBlockWithinState',
    label: 'Stop Send out within the state without an e-way bill',
    help: 'Off: within our state a missing e-way bill is a warning only, until the CA confirms the rules. Going to another state is always stopped without one.',
    group: 'Job work',
    type: 'boolean',
    default: false,
    affects: 'Send out',
  },
  {
    key: 'jobWorkOverReceiptPct',
    label: 'Better yield allowed %',
    help: 'When a process makes something else (fabric into cut sets), how much more may come back than the yield allows for the input used. Within it, the receipt is taken and marked "better yield"; beyond it, it is refused.',
    group: 'Job work',
    type: 'number',
    default: 2,
    min: 0,
    max: 50,
    affects: 'Receive back',
  },
  {
    key: 'jobWorkChargesHeadId',
    label: "Job Work Charges head for job workers' bills",
    help: "The expense head a job worker's bill goes to when its process names none (Masters → Processes). Pick it once; until it is set, a bill for a process with no head of its own is refused.",
    group: 'Job work',
    type: 'expenseHead',
    default: '',
    affects: "Book job worker's bill",
  },
  {
    key: 'jobWorkRecoveryLedgerId',
    label: 'Ledger job work recoveries are credited to',
    help: "A debit note to a job worker — for pieces they damaged, rejected, lost or spoiled beyond the allowance — debits them and credits this ledger. Pick it once; until it is set, no job work debit note is raised.",
    group: 'Job work',
    type: 'ledger',
    default: '',
    affects: 'Settle → Raise debit note, and its posting',
  },
  {
    key: 'jobWorkDebitNoteGstPct',
    label: 'GST % on a job work debit note',
    help: 'The GST charged on a debit note to a job worker — for pieces they damaged, lost or spoiled beyond the allowance. Ask your CA which rate applies: until it is set, no job work debit note can be raised.',
    group: 'Job work',
    type: 'select',
    default: '',
    options: [
      { value: '', label: 'Not set — ask your CA' },
      { value: '0', label: '0% (no GST)' },
      { value: '5', label: '5%' },
      { value: '12', label: '12%' },
      { value: '18', label: '18%' },
    ],
    affects: 'Settle → Raise debit note',
  },
  {
    key: 'jobWorkLostLimit',
    label: 'Write off as lost: value limit (₹)',
    help: 'Closing a challan by hand writes what is still out off as lost. Up to this value anyone who approves stock may do it (not the person who sent the challan); above it, only someone given "Write off large job work losses" in Settings → People → Roles.',
    group: 'Job work',
    type: 'number',
    default: 25000,
    min: 0,
    max: 100000000,
    affects: 'Close by hand',
  },
  {
    key: 'jobWorkReworkRounds',
    label: 'Rework rounds before reject or B-grade',
    help: 'How many times the same pieces may go back to a job worker for rework. After that they are rejected or accepted as B-grade at inspection.',
    group: 'Job work',
    type: 'number',
    default: 2,
    min: 0,
    max: 10,
    affects: 'Inspection and Send back for rework',
  },
  // ── Job Work Out Phase 6 (docs/15 §17): reports, alerts and ITC-04 ──
  {
    key: 'jobWorkAgeingDays1',
    label: 'Days out: first band',
    help: 'Goods out at a job worker longer than this are flagged in the reports and alerts. With the second and third bands below: 30, 60, 90 days by default.',
    group: 'Job work',
    type: 'number',
    default: 30,
    min: 1,
    max: 365,
    affects: 'Job worker stock report, the hub dashboard and job work alerts',
  },
  {
    key: 'jobWorkAgeingDays2',
    label: 'Days out: second band',
    help: 'The second ageing band, above the first.',
    group: 'Job work',
    type: 'number',
    default: 60,
    min: 1,
    max: 365,
    affects: 'Job worker stock report, the hub dashboard and job work alerts',
  },
  {
    key: 'jobWorkAgeingDays3',
    label: 'Days out: third band',
    help: 'The third ageing band, above the second.',
    group: 'Job work',
    type: 'number',
    default: 90,
    min: 1,
    max: 730,
    affects: 'Job worker stock report, the hub dashboard and job work alerts',
  },
  {
    key: 'jobWorkGstWarnDays',
    label: 'Warn before the GST return-by date (days)',
    help: 'Goods still out this many days before their one-year (inputs) or three-year (capital goods) GST date are flagged. Past the date they go on the deemed-supply list for the accountant.',
    group: 'Job work',
    type: 'number',
    default: 60,
    min: 1,
    max: 365,
    affects: 'GST return-by register, the hub dashboard and job work alerts',
  },
  {
    key: 'itc04Frequency',
    label: 'ITC-04 is filed',
    help: 'Half-yearly when the aggregate turnover of the last financial year was above ₹5 crore, yearly otherwise. Ask your CA: until it is set, the ITC-04 report asks for it.',
    group: 'Job work',
    type: 'select',
    default: '',
    options: [
      { value: '', label: 'Not set — ask your CA' },
      { value: 'HALF_YEARLY', label: 'Half-yearly (turnover above ₹5 crore last year)' },
      { value: 'YEARLY', label: 'Yearly (₹5 crore or less)' },
    ],
    affects: 'The ITC-04 report',
  },
  {
    key: 'jobWorkInspectWaitDays',
    label: 'Alert when inspection waits more than (days)',
    help: 'Goods received back and still waiting for inspection after this many days raise an alert.',
    group: 'Job work',
    type: 'number',
    default: 3,
    min: 1,
    max: 90,
    affects: 'Job work alerts',
  },
  {
    key: 'jobWorkUnbilledDays',
    label: 'Alert when passed work is unbilled for more than (days)',
    help: 'Job work charges with no bill after this many days raise an alert.',
    group: 'Job work',
    type: 'number',
    default: 30,
    min: 1,
    max: 365,
    affects: 'Job work alerts and the Charges report',
  },
]

const byKey = new Map(PREFERENCES.map((p) => [p.key, p]))

/** Rejects unknown keys, and holds each value to the type its definition declares. */
export const preferencesPatchSchema = z
  .record(z.union([z.string(), z.number(), z.boolean()]))
  .superRefine((patch, ctx) => {
    for (const [key, value] of Object.entries(patch)) {
      const def = byKey.get(key)
      if (!def) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `Unknown setting '${key}'` })
        continue
      }

      if (def.type === 'boolean' && typeof value !== 'boolean') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Expected true or false' })
      }

      if (def.type === 'number') {
        const n = Number(value)
        if (!Number.isFinite(n)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Expected a number' })
        } else if (def.min !== undefined && n < def.min) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `Cannot be below ${def.min}` })
        } else if (def.max !== undefined && n > def.max) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `Cannot be above ${def.max}` })
        }
      }

      if (def.type === 'ledger' && typeof value !== 'string') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Pick a ledger' })
      }

      if (def.type === 'expenseHead' && typeof value !== 'string') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Pick an expense head' })
      }

      if (def.type === 'select') {
        const allowed = def.options?.map((o) => o.value) ?? []
        if (!allowed.includes(String(value))) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `Choose one of: ${allowed.join(', ')}`,
          })
        }
      }
    }
  })

/** Every preference, defaults first, with saved values laid over the top. */
export function withDefaults(saved: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const def of PREFERENCES) {
    out[def.key] = saved[def.key] ?? def.default
  }
  return out
}
