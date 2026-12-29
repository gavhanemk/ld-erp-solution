import { assertQtyFitsUnits } from '../unitQuantity.service'
import { approveRequisition, refuseRequisition } from '../requisition.service'
import { prisma } from '@ld-erp/database'
import { recordAudit } from '../../lib/audit'
import { nextDocumentNumber } from '../../lib/docNumber'
import { withGeneratedCode } from '../../lib/masterCode'
import { assertItemStyleColorValid } from '../../lib/itemStyleColor'
import { typeFitsGroup } from '@ld-erp/shared'
import { groupOfCategory, typeMismatchMessage } from '../itemGroups.service'
import { logger } from '../../utils/logger'
import { AppError } from '../../middleware/errorHandler'
import { assertGeneralStores } from '../../lib/sampleStore'
import { ITEM_SHADE, itemShadeText } from '../../lib/fabric'
import { assertNoVariantParents, pickAVariantText, variantParentsAmong } from '../../lib/variants'
import { approveSalesOrder, rejectSalesOrder } from '../salesOrder.service'
import {
  createCustomerSchema,
  createItemSchema,
  createSupplierSchema,
  updateBrokerSchema,
  updateCustomerSchema,
  updateItemSchema,
  updateSupplierSchema,
} from '../../schemas/master.schemas'
import { checkTicket, mintTicket } from './confirm'
import type { ErpTool } from './tools'
import { grantsAllowKey, isSuperRole } from '../../lib/access'

/**
 * What the assistant is allowed to change.
 *
 * The read tools answer questions. These change the mill's records, so they
 * carry four guarantees the read side does not need:
 *
 *   1. **Two permissions, not one.** A role needs the module permission the same
 *      act would need on the screen — masters:create to add a supplier — *and*
 *      a chat switch: `ai:create` to change records, `ai:approve` to decide
 *      them. Someone can be allowed to add suppliers at their desk and not from
 *      a phone in a corridor, or to approve from a corridor and never type a
 *      supplier in at all. Both are per-role decisions in Settings → Roles
 *      rather than rules in this file.
 *   2. **Nothing happens on the first ask.** Every write validates, shows exactly
 *      what would be saved, and stops. It saves only when the person has said
 *      yes and handed back a ticket. See confirm.ts for why that cannot be
 *      faked by the model.
 *   3. **The same rules as the screens.** The same Zod schemas the web forms
 *      post through, the same document numbering, the same refusals. There is no
 *      second, laxer way into the database.
 *   4. **The audit row names the person, not the assistant.** Whoever confirmed
 *      it owns the change. The row also records that it came through the chat.
 *
 * What is deliberately absent: anything that moves money or stock. No invoices,
 * no payments, no stock issues, no goods receipts. Those carry a document
 * number, a tax position and a legal life, and they are worth the two minutes
 * it takes to fill the form in. Approving is here, because approving from a
 * corridor is the whole reason an MD wanted this.
 */

/**
 * The switches that say a role may change things through the chat at all.
 *
 * Two, not one, because they are different decisions. An MD approves from a
 * corridor and never types a new supplier in; a store clerk is the other way
 * round. Both map onto permissions that already exist in the grid, so this is
 * ticked in Settings → Roles rather than written here.
 */
export const AI_GATE = {
  change: 'ai:create',
  decide: 'ai:approve',
} as const

export const AI_WRITE_PERMISSIONS: string[] = [AI_GATE.change, AI_GATE.decide]

/** A change that has been described to somebody and is waiting on their answer. */
export interface Proposal {
  tool: string
  args: Record<string, unknown>
  ticket: string
  /** The same content as title/fields, flattened for the model. */
  summary: string
  /** For the chat to draw a card. */
  title: string
  fields: Array<{ label: string; value: string }>
  note?: string
}

export interface WriteContext {
  userId: string
  userName: string
  ip: string | null
  /** How many things the person has said. A ticket can only be spent on a later one. */
  turnCount: number
  can: (permission: string) => boolean
  /** Called when the tool still needs something, so it can be drawn as buttons. */
  onQuestion?: (question: { question: string; choices: string[] }) => void
  /** Called when a change is described. The caller remembers it for next time. */
  onProposal?: (proposal: Proposal) => void
  /** Called once something is actually saved, so the waiting proposal is cleared. */
  onCommitted?: () => void
}

/**
 * What a write would do, once names have been turned into records.
 *
 * Structured rather than a paragraph, because the chat draws it as a card with
 * a Confirm button. A person checking figures wants them in a column, not in a
 * sentence — and a field the model quietly dropped is a field nobody can spot
 * missing from prose.
 */
export interface Built {
  /** "Add a supplier", "Change Meridian Zip Works". */
  title: string
  /** One row per thing that would be saved. */
  fields: Array<{ label: string; value: string }>
  /** Anything the person should know before agreeing. */
  note?: string
  /** Carried from build to commit so the lookups are not done twice. */
  payload: Record<string, unknown>
}

/** The same thing as text, for the model to read back if it needs to. */
export function asText(built: Built): string {
  return [
    `${built.title}:`,
    ...built.fields.map((f) => `  ${f.label}: ${f.value}`),
    ...(built.note ? ['', built.note] : []),
  ].join('\n')
}

/** Turns a data object into display rows, skipping anything empty. */
const rows = (o: Record<string, unknown>): Array<{ label: string; value: string }> =>
  Object.entries(o)
    .filter(([, v]) => has(v))
    .map(([label, value]) => ({ label, value: String(value) }))

interface WriteDefinition {
  tool: ErpTool
  /** Which of the two chat switches this one sits behind. */
  gate: (typeof AI_GATE)[keyof typeof AI_GATE]
  /**
   * Resolves names to records, validates, and describes. Runs on both passes —
   * on the second it re-checks, so a record deleted between the preview and the
   * confirmation cannot be written to.
   */
  build: (args: Args) => Promise<Built>
  commit: (built: Built, ctx: WriteContext) => Promise<{ saved: true; message: string }>
}

type Args = Record<string, unknown>

/**
 * Whether a value was actually given.
 *
 * The strings "undefined", "null" and "none" count as absent. A model asked to
 * resend everything it has will sometimes fill a gap with the word for the
 * gap, and "I do not have a category called undefined" is a poor thing to say
 * to somebody.
 */
const has = (v: unknown): boolean => {
  if (v === undefined || v === null || v === '') return false
  if (typeof v !== 'string') return true
  const t = v.trim().toLowerCase()
  return t !== '' && t !== 'undefined' && t !== 'null' && t !== 'none' && t !== 'n/a'
}

/**
 * Thrown by a build when something still has to be asked.
 *
 * Not an error in any real sense — it is the tool taking its turn in the
 * conversation. It carries the question and, where there is a fixed set of
 * answers, the buttons to draw.
 */
export class NeedMore extends Error {
  constructor(
    readonly field: string,
    readonly question: string,
    readonly choices?: string[],
  ) {
    super(question)
    this.name = 'NeedMore'
  }
}

/** One thing to ask for, in order. */
interface Ask {
  field: string
  question: string
  /** Fixed answers, drawn as buttons. A function when they come from the database. */
  choices?: string[] | (() => Promise<string[]>)
}

/**
 * Walks the list and stops at the first thing missing.
 *
 * A field the person has declined counts as answered — they said "skip", and
 * asking again would be arguing with them. The model records that by naming
 * the field in `skipped`.
 */
async function require_(args: Args, asks: Ask[]): Promise<void> {
  const declined = new Set(
    String(args.skipped ?? '')
      .split(/[,|]/)
      .map((f) => f.trim().toLowerCase())
      .filter(Boolean),
  )

  for (const ask of asks) {
    if (has(args[ask.field]) || declined.has(ask.field.toLowerCase())) continue
    const choices =
      typeof ask.choices === 'function' ? await ask.choices() : ask.choices
    throw new NeedMore(ask.field, ask.question, choices)
  }
}

/**
 * Finds a record by a name somebody typed back.
 *
 * "Labels & Tags", "Labels and Tags" and "labels&tags" are the same answer. An
 * exact contains treats them as three, and the person is told their own
 * category does not exist — which is the most annoying possible reply.
 */
async function matchByName<T extends { id: string; name: string }>(
  rows: T[],
  needle: string,
): Promise<T | null> {
  const flatten = (v: string) =>
    v.toLowerCase().replace(/and/g, '&').replace(/[^a-z0-9&]/g, '')

  const wanted = flatten(needle)
  if (!wanted) return null

  return (
    rows.find((r) => flatten(r.name) === wanted) ??
    rows.find((r) => flatten(r.name).includes(wanted) || wanted.includes(flatten(r.name))) ??
    null
  )
}

/** The lists that live in the database, so a mill's own words come back. */
const fromDb = {
  itemCategories: async () =>
    (await prisma.itemCategory.findMany({ where: { isActive: true }, select: { name: true }, orderBy: { name: 'asc' } })).map((c) => c.name),
  units: async () =>
    (await prisma.uOM.findMany({ select: { symbol: true }, orderBy: { name: 'asc' } })).map((u) => u.symbol),
  departments: async () =>
    (await prisma.department.findMany({ where: { isActive: true }, select: { name: true }, orderBy: { name: 'asc' } })).map((d) => d.name),
  warehouses: async () =>
    (await prisma.warehouse.findMany({ where: { isActive: true }, select: { name: true }, orderBy: { name: 'asc' } })).map((w) => w.name),
  styles: async () =>
    (await prisma.style.findMany({ where: { isActive: true }, select: { name: true }, orderBy: { name: 'asc' } })).map((s) => s.name),
}

/** Fixed in the software, written the way people say them. */
const SUPPLIER_SUPPLIES = ['Fabric', 'Thread', 'Button', 'Lining', 'Label', 'Packaging', 'Trim', 'Transport', 'Service', 'Other']
const CUSTOMER_KINDS = ['Domestic', 'Export', 'Job work', 'VHAGAR dealer']
const like = (v: string) => ({ contains: v, mode: 'insensitive' as const })

/** Only the keys the caller actually sent, so a partial update stays partial. */
const given = (args: Args, drop: string[] = []): Args =>
  Object.fromEntries(
    Object.entries(args).filter(([k, v]) => has(v) && k !== 'confirm' && !drop.includes(k)),
  )

/**
 * Field names as a person would say them.
 *
 * "creditDays" is what the column is called; "Days to pay" is what the person
 * checking the card needs to read. A summary they have to decode is a summary
 * they will wave through.
 */
const LABELS: Record<string, string> = {
  name: 'Name',
  type: 'Type',
  category: 'Supplies',
  phone: 'Phone',
  email: 'Email',
  gstin: 'GSTIN',
  pan: 'PAN',
  city: 'City',
  state: 'State',
  billingCity: 'City',
  billingState: 'State',
  billingStateCode: 'State code',
  stateCode: 'State code',
  creditDays: 'Days to pay',
  creditLimit: 'Credit limit',
  leadTimeDays: 'Lead time (days)',
  isMsme: 'MSME registered',
  hsnCode: 'HSN',
  standardRate: 'Rate',
  reorderLevel: 'Reorder level',
  minStock: 'Minimum stock',
  maxStock: 'Maximum stock',
  code: 'Code',
}

/** Display rows, in a sensible order, with the code left out — it is automatic. */
const readable = (data: Args, labels: Record<string, string>) =>
  Object.entries(data)
    .filter(([k, v]) => has(v) && k !== 'code')
    .map(([k, v]) => ({
      label: labels[k] ?? k,
      value: typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v),
    }))

/** Runs a Zod schema and turns the first complaint into one plain sentence. */
function check<T>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T; error?: { errors: Array<{ path: (string | number)[]; message: string }> } } }, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const first = result.error!.errors[0]
    const field = first.path.filter((p) => p !== '').join('.')
    throw new Error(field ? `${field}: ${first.message}` : first.message)
  }
  return result.data as T
}

/**
 * Turns a name into the record it means, and refuses when it is not sure.
 *
 * "Update Kanha's credit days to 45" is only safe if exactly one customer is
 * called Kanha. Two matches has to become a question, never a coin toss.
 */
function one<T extends { name: string; code: string }>(rows: T[], needle: string, what: string): T {
  if (rows.length === 0) throw new Error(`No ${what} matching "${needle}".`)
  if (rows.length > 1) {
    throw new Error(
      `"${needle}" matches ${rows.length}: ${rows.map((r) => `${r.name} (${r.code})`).join(', ')}. Which one?`,
    )
  }
  return rows[0]
}

type PartyKind = 'customer' | 'supplier' | 'broker'

/**
 * What kind of item a category implies.
 *
 * Matched on a word within the category name rather than the whole thing, so a
 * mill that renames "Fabric" to "Fabrics & Greige" keeps working. Anything not
 * listed falls through and is asked about.
 */
const TYPE_FROM_CATEGORY: Array<[RegExp, string]> = [
  [/fabric|cloth|greige|yarn|thread/i, 'RAW_MATERIAL'],
  [/label|tag|button|fastener|trim|accessor|zip/i, 'TRIM'],
  [/pack/i, 'PACKING_MATERIAL'],
  [/fixed asset|machine|machinery|computer|furniture|equipment/i, 'FIXED_ASSET'],
  [/consumable|spare|stationer/i, 'CONSUMABLE'],
  [/finished|garment/i, 'FINISHED_GOOD'],
]

const typeForCategory = (categoryName: string): string | null =>
  TYPE_FROM_CATEGORY.find(([pattern]) => pattern.test(categoryName))?.[1] ?? null

async function findParty(kind: PartyKind, needle: string) {
  const delegate = prisma[kind] as unknown as {
    findMany: (a: unknown) => Promise<Array<{ id: string; name: string; code: string }>>
  }
  const rows = await delegate.findMany({
    where: { OR: [{ name: like(needle) }, { code: like(needle) }] },
    select: { id: true, name: true, code: true },
    take: 5,
  })
  return one(rows, needle, kind)
}

/**
 * An item by name or code, with its colour and size beside its name, so two
 * variants of one button read apart. A code typed in full is that item, even
 * though its variants' codes start with it. For a document that leads to
 * stock (`stockable`), a parent is passed over — its variants hold the stock,
 * as the screens' stockable pickers do — and named with them when it is all
 * that matched.
 */
async function findItem(needle: string, opts: { stockable?: boolean } = {}) {
  const words = needle.trim().split(/\s+/).filter(Boolean)
  const match = { OR: [{ code: like(needle) }, { AND: words.map((w) => ({ name: like(w) })) }] }
  const rows = await prisma.item.findMany({
    where: opts.stockable ? { ...match, variants: { none: {} } } : match,
    select: { id: true, name: true, code: true, ...ITEM_SHADE },
    take: 5,
  })
  if (!rows.length && opts.stockable) {
    const parents = await variantParentsAmong(prisma, (await prisma.item.findMany({ where: match, select: { id: true }, take: 2 })).map((p) => p.id))
    if (parents.size === 1) throw new Error(pickAVariantText([...parents.values()][0]))
  }
  const shown = rows.map((r) => {
    const shade = itemShadeText(r)
    return { id: r.id, code: r.code, name: shade ? `${r.name} (${shade})` : r.name }
  })
  const exact = shown.filter((r) => r.code.toLowerCase() === needle.trim().toLowerCase())
  return exact.length === 1 ? exact[0] : one(shown, needle, 'item')
}

async function auditWrite(
  ctx: WriteContext,
  module: string,
  action: 'CREATE' | 'UPDATE' | 'DELETE' | 'APPROVE' | 'REJECT',
  entityType: string,
  entityId: string,
  before: unknown,
  after: unknown,
) {
  await recordAudit(ctx.userId, ctx.ip, {
    module,
    action,
    entityType,
    entityId,
    before,
    // The trail says how as well as what. A change made through a chat window in
    // a corridor is worth telling apart from one typed into a form at a desk.
    after: { ...(after as object), viaAssistant: true },
  })
}

// ── Shared parameter shapes ─────────────────────────────────────────────────

const CONFIRM_PARAM = {
  confirm: {
    type: 'string',
    description: 'The confirmation code from the previous call, once the person has agreed.',
  },
  skipped: {
    type: 'string',
    description:
      'Fields the person declined to give, separated by commas — e.g. "phone,city". Add a field here when they say skip, later, or I do not know, so they are not asked again.',
  },
} as const

const PARTY_FIELDS = {
  phone: { type: 'string', description: 'Phone number' },
  email: { type: 'string', description: 'Email address' },
  gstin: { type: 'string', description: '15-character GSTIN' },
  pan: { type: 'string', description: '10-character PAN' },
  creditDays: { type: 'number', description: 'Days they get to pay' },
} as const

// ── The writes ──────────────────────────────────────────────────────────────

const WRITES: WriteDefinition[] = [
  {
    tool: {
      name: 'create_customer',
      description:
        'Add a customer.' +" Call this the moment somebody asks, with whatever they have already told you — even if that is only a name. It answers with the next thing it needs, and the choices to offer. Never hold back waiting until you have everything."+
        ' Shows exactly what would be saved and saves nothing until the person agrees.',
      needs: 'masters:create',
      gather: [
        'their full name, as it should read on an invoice',
        'what kind of buyer they are — call get_options with customer_types and offer the list',
        'which city they are in',
        'their phone number',
        'their GSTIN, or that they do not have one',
        'how many days they get to pay',
      ],
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Their name' },
          type: {
            type: 'string',
            description: 'What kind of buyer',
            enum: ['DOMESTIC', 'EXPORT', 'JOB_WORK', 'VHAGAR_DEALER'],
          },
          ...PARTY_FIELDS,
          city: { type: 'string', description: 'Billing city' },
          state: { type: 'string', description: 'Billing state' },
          creditLimit: { type: 'number', description: 'Credit limit in rupees' },
          ...CONFIRM_PARAM,
        },
        required: [],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      await require_(a, [
        { field: 'name', question: 'What is the customer called?' },
        { field: 'type', question: 'What kind of buyer are they?', choices: CUSTOMER_KINDS },
        { field: 'city', question: 'Which city are they in?' },
        { field: 'phone', question: 'What is their phone number?' },
      ])

      const data = check(createCustomerSchema, {
        name: a.name,
        type: a.type,
        phone: a.phone,
        email: a.email,
        gstin: a.gstin,
        pan: a.pan,
        billingCity: a.city,
        billingState: a.state,
        // The two-digit state code decides CGST+SGST against IGST, and it is the
        // first two characters of the GSTIN — so it is derived, never asked for.
        billingStateCode: has(a.gstin) ? String(a.gstin).slice(0, 2) : undefined,
        creditDays: a.creditDays,
        creditLimit: a.creditLimit,
      })
      return {
        title: 'Add a customer',
        fields: readable(data as Args, LABELS),
        note: 'A code will be given to it automatically.',
        payload: data as Args,
      }
    },
    commit: async ({ payload }, ctx) => {
      const row = await withGeneratedCode('customer', payload, (data) =>
        prisma.customer.create({ data: data as never }),
      )
      await auditWrite(ctx, 'masters', 'CREATE', 'Customer', row.id, undefined, row)
      return { saved: true, message: `${row.name} added as ${row.code}.` }
    },
  },

  {
    tool: {
      name: 'create_supplier',
      description:
        'Add a supplier.' +" Call this the moment somebody asks, with whatever they have already told you — even if that is only a name. It answers with the next thing it needs, and the choices to offer. Never hold back waiting until you have everything."+
        ' Shows exactly what would be saved and saves nothing until the person agrees.',
      needs: 'masters:create',
      gather: [
        'their full name',
        'what they supply — call get_options with supplier_categories and offer the list. NEVER guess this from their name.',
        'which city they are in',
        'their phone number',
        'their GSTIN, or that they do not have one',
        'how many days we get to pay them',
      ],
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Their name' },
          category: {
            type: 'string',
            description: 'What they supply',
            enum: ['FABRIC', 'THREAD', 'BUTTON', 'LINING', 'LABEL', 'PACKAGING', 'TRIM', 'TRANSPORT', 'SERVICE', 'OTHER'],
          },
          ...PARTY_FIELDS,
          city: { type: 'string', description: 'City' },
          state: { type: 'string', description: 'State' },
          leadTimeDays: { type: 'number', description: 'Days from order to delivery' },
          isMsme: {
            type: 'boolean',
            description: 'Registered under MSME — payment then falls due within 45 days by law',
          },
          ...CONFIRM_PARAM,
        },
        required: [],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      await require_(a, [
        { field: 'name', question: 'What is the supplier called?' },
        { field: 'category', question: 'What do they supply?', choices: SUPPLIER_SUPPLIES },
        { field: 'city', question: 'Which city are they in?' },
        { field: 'phone', question: 'What is their phone number?' },
      ])

      const data = check(createSupplierSchema, {
        name: a.name,
        category: a.category,
        phone: a.phone,
        email: a.email,
        gstin: a.gstin,
        pan: a.pan,
        city: a.city,
        state: a.state,
        stateCode: has(a.gstin) ? String(a.gstin).slice(0, 2) : undefined,
        creditDays: a.creditDays,
        leadTimeDays: a.leadTimeDays,
        isMsme: a.isMsme,
      })
      return {
        title: 'Add a supplier',
        fields: readable(data as Args, LABELS),
        note: 'A code will be given to it automatically.',
        payload: data as Args,
      }
    },
    commit: async ({ payload }, ctx) => {
      const row = await withGeneratedCode('supplier', payload, (data) =>
        prisma.supplier.create({ data: data as never }),
      )
      await auditWrite(ctx, 'masters', 'CREATE', 'Supplier', row.id, undefined, row)
      return { saved: true, message: `${row.name} added as ${row.code}.` }
    },
  },

  {
    tool: {
      name: 'create_item',
      description:
        'Add an item to the item master.' +" Call this the moment somebody asks, with whatever they have already told you — even if that is only a name. It answers with the next thing it needs, and the choices to offer. Never hold back waiting until you have everything."+
        ' Category, unit and GST rate are given by name and matched to the existing masters.' +
        ' A finished good is one style in one colour — ask which style, then offer that style\'s own colours.',
      needs: 'masters:create',
      gather: [
        'what the item is called',
        'which category it belongs to — call get_options with item_categories, then offer_choices with that list',
        'which unit it is measured in — call get_options with units, then offer_choices with that list',
        'its usual rate per unit, in rupees',
        'the level at which it should be reordered',
        'if it is a finished good, which style — call get_options with styles, then offer_choices with that list — then which of that style\'s own colours',
      ],
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Item name' },
          category: { type: 'string', description: 'Category name, e.g. Fabric, Thread, Packing Material' },
          unit: { type: 'string', description: 'Unit symbol, e.g. mtr, pcs, kg, roll' },
          type: {
            type: 'string',
            description:
              'Leave this out. It is worked out from the category, and asking for it is asking the same question twice in words nobody uses. Send it only if the person volunteers a correction.',
            enum: ['RAW_MATERIAL', 'SEMI_FINISHED', 'FINISHED_GOOD', 'CONSUMABLE', 'PACKING_MATERIAL', 'TRIM', 'FIXED_ASSET'],
          },
          hsnCode: { type: 'string', description: 'HSN code' },
          gstRate: { type: 'number', description: 'GST percentage, e.g. 5, 12, 18' },
          standardRate: { type: 'number', description: 'Usual rate per unit in rupees' },
          reorderLevel: { type: 'number', description: 'Order more when stock falls to this' },
          style: { type: 'string', description: 'Which style this is — only for a finished good' },
          color: { type: 'string', description: "One of that style's own colours — only for a finished good" },
          ...CONFIRM_PARAM,
        },
        required: [],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      await require_(a, [
        { field: 'name', question: 'What is the item called?' },
        { field: 'category', question: 'Which category is it in?', choices: fromDb.itemCategories },
        { field: 'unit', question: 'Which unit is it measured in?', choices: fromDb.units },
        { field: 'standardRate', question: 'What is the usual rate for one unit?' },
      ])

      const category = await matchByName(
        await prisma.itemCategory.findMany({ where: { isActive: true } }),
        String(a.category),
      )
      if (!category) {
        throw new NeedMore(
          'category',
          `I do not have a category called "${a.category}". Which is it?`,
          await fromDb.itemCategories(),
        )
      }

      const units = await prisma.uOM.findMany()
      const uom =
        (await matchByName(units.map((u) => ({ ...u, name: u.symbol })), String(a.unit))) ??
        (await matchByName(units, String(a.unit)))
      if (!uom) {
        // Ask again with the buttons rather than stopping. Somebody typed
        // "pices" and got told off; they should just be shown the list.
        throw new NeedMore(
          'unit',
          `I do not have a unit called "${a.unit}". Which is it?`,
          await fromDb.units(),
        )
      }

      let taxRateId: string | undefined
      if (has(a.gstRate)) {
        const tax = await prisma.taxRate.findFirst({ where: { rate: Number(a.gstRate) } })
        if (!tax) throw new Error(`There is no ${a.gstRate}% GST rate set up. Add it in Settings first.`)
        taxRateId = tax.id
      }

      // Asked for only when the category does not settle it. "Labels & Tags"
      // is a trim; nobody adding a label should be asked a second time in
      // words they would never use.
      const type = has(a.type) ? String(a.type) : typeForCategory(category.name)
      if (!type) {
        throw new Error(
          `I cannot tell what kind of item goes in "${category.name}". Is it a raw material, a trim, packing material, a consumable, or a finished good?`,
        )
      }
      // The type has to fit the category's tab of Items & Products, as on screen.
      const filed = await groupOfCategory(category.id)
      if (filed && !typeFitsGroup(type, filed.group)) throw new Error(typeMismatchMessage(type, filed.name, filed.group))

      // A finished good is one style in one colour. Neither question makes
      // sense until we know it is a finished good, so they are only asked
      // here — not in the static require_ list at the top, which runs before
      // the category (and so the type) is known.
      let style: { id: string; name: string; colors: string[] } | undefined
      if (type === 'FINISHED_GOOD') {
        if (!has(a.style)) {
          throw new NeedMore('style', 'Which style is this?', await fromDb.styles())
        }
        style =
          (await matchByName(
            await prisma.style.findMany({ where: { isActive: true }, select: { id: true, name: true, colors: true } }),
            String(a.style),
          )) ?? undefined
        if (!style) {
          throw new NeedMore(
            'style',
            `I do not have a style called "${a.style}". Which is it?`,
            await fromDb.styles(),
          )
        }
        if (!has(a.color)) {
          throw new NeedMore('color', `Which colour — ${style.name} comes in ${style.colors.join(', ')}?`, style.colors)
        }
      }

      // Canonicalises the colour to the style's own spelling and catches a
      // duplicate style + colour here, conversationally, rather than as a
      // raw database error once the person has already said yes. The same
      // check the /items screen itself runs.
      const styleColor = await assertItemStyleColorValid(type, style?.id, style ? String(a.color) : undefined)

      const data = check(createItemSchema, {
        name: a.name,
        type,
        categoryId: category.id,
        uomId: uom.id,
        hsnCode: a.hsnCode,
        taxRateId,
        standardRate: a.standardRate,
        reorderLevel: a.reorderLevel,
        styleId: styleColor.styleId,
        color: styleColor.color,
      })

      const KIND: Record<string, string> = {
        RAW_MATERIAL: 'Raw material',
        SEMI_FINISHED: 'Semi finished',
        FINISHED_GOOD: 'Finished good',
        CONSUMABLE: 'Consumable',
        PACKING_MATERIAL: 'Packing material',
        TRIM: 'Trim',
        FIXED_ASSET: 'Fixed asset',
      }

      const shown = {
        Name: a.name,
        Kind: KIND[type] ?? type,
        Category: category.name,
        Unit: uom.symbol,
        ...(has(a.hsnCode) ? { HSN: a.hsnCode } : {}),
        ...(has(a.gstRate) ? { GST: `${a.gstRate}%` } : {}),
        ...(has(a.standardRate) ? { Rate: `₹${a.standardRate}` } : {}),
        ...(has(a.reorderLevel) ? { 'Reorder level': a.reorderLevel } : {}),
        ...(style ? { Style: style.name, Colour: styleColor.color } : {}),
      }
      return {
        title: 'Add an item',
        fields: rows(shown),
        note: has(a.type)
          ? 'A code will be given to it automatically.'
          : `Kind worked out from the category. A code will be given automatically.`,
        payload: data as Args,
      }
    },
    commit: async ({ payload }, ctx) => {
      const row = await withGeneratedCode('item', payload, (data) =>
        prisma.item.create({ data: data as never }),
      )
      await auditWrite(ctx, 'masters', 'CREATE', 'Item', row.id, undefined, row)
      return { saved: true, message: `${row.name} added as ${row.code}.` }
    },
  },

  {
    tool: {
      name: 'update_party',
      description:
        'Change details on an existing customer, supplier or broker. Only the fields given are changed; everything else is left alone.',
      needs: 'masters:edit',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: 'Which register', enum: ['customer', 'supplier', 'broker'] },
          find: { type: 'string', description: 'Their name or code' },
          name: { type: 'string', description: 'A new name' },
          ...PARTY_FIELDS,
          creditLimit: { type: 'number', description: 'Credit limit in rupees (customers)' },
          leadTimeDays: { type: 'number', description: 'Lead time in days (suppliers)' },
          ...CONFIRM_PARAM,
        },
        required: ['kind', 'find'],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      const kind = String(a.kind) as PartyKind
      const row = await findParty(kind, String(a.find))
      const changes = given(a, ['kind', 'find'])
      if (Object.keys(changes).length === 0) {
        throw new Error('Nothing to change — say what should be different.')
      }

      const schema =
        kind === 'customer' ? updateCustomerSchema : kind === 'supplier' ? updateSupplierSchema : updateBrokerSchema
      const data = check(schema, changes)

      return {
        title: `Change ${row.name}`,
        fields: readable(changes, LABELS),
        note: `${row.code} · only these are changed; everything else stays as it is.`,
        payload: { kind, id: row.id, name: row.name, data: data as Args },
      }
    },
    commit: async ({ payload }, ctx) => {
      const kind = payload.kind as PartyKind
      const delegate = prisma[kind] as unknown as {
        findUnique: (a: unknown) => Promise<unknown>
        update: (a: unknown) => Promise<{ id: string; name: string }>
      }
      const before = await delegate.findUnique({ where: { id: payload.id } })
      const after = await delegate.update({ where: { id: payload.id }, data: payload.data as never })
      await auditWrite(ctx, 'masters', 'UPDATE', kind[0].toUpperCase() + kind.slice(1), String(payload.id), before, after)
      return { saved: true, message: `${after.name} updated.` }
    },
  },

  {
    tool: {
      name: 'update_item',
      description:
        'Change details on an existing item — rate, reorder level, HSN. Only the fields given are changed.',
      needs: 'masters:edit',
      parameters: {
        type: 'object',
        properties: {
          find: { type: 'string', description: 'Item name or code' },
          name: { type: 'string', description: 'A new name' },
          hsnCode: { type: 'string', description: 'HSN code' },
          standardRate: { type: 'number', description: 'Usual rate per unit' },
          reorderLevel: { type: 'number', description: 'Order more when stock falls to this' },
          minStock: { type: 'number', description: 'Minimum stock' },
          maxStock: { type: 'number', description: 'Maximum stock' },
          ...CONFIRM_PARAM,
        },
        required: ['find'],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      const item = await findItem(String(a.find))
      const changes = given(a, ['find'])
      if (Object.keys(changes).length === 0) {
        throw new Error('Nothing to change — say what should be different.')
      }
      const data = check(updateItemSchema, changes)
      return {
        title: `Change ${item.name}`,
        fields: readable(changes, LABELS),
        note: `${item.code} · only these are changed; everything else stays as it is.`,
        payload: { id: item.id, data: data as Args },
      }
    },
    commit: async ({ payload }, ctx) => {
      const before = await prisma.item.findUnique({ where: { id: String(payload.id) } })
      const after = await prisma.item.update({
        where: { id: String(payload.id) },
        data: payload.data as never,
      })
      await auditWrite(ctx, 'masters', 'UPDATE', 'Item', after.id, before, after)
      return { saved: true, message: `${after.name} updated.` }
    },
  },

  {
    tool: {
      name: 'deactivate_record',
      description:
        'Stop a customer, supplier, broker or item being used. It leaves the dropdowns but stays on every document that already used it — master data is never truly deleted.',
      needs: 'masters:delete',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            description: 'What to deactivate',
            enum: ['customer', 'supplier', 'broker', 'item'],
          },
          find: { type: 'string', description: 'Name or code' },
          ...CONFIRM_PARAM,
        },
        required: ['kind', 'find'],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      const kind = String(a.kind)
      const row = kind === 'item' ? await findItem(String(a.find)) : await findParty(kind as PartyKind, String(a.find))
      return {
        title: `Deactivate ${row.name}`,
        fields: [
          { label: 'Code', value: row.code },
          { label: 'Register', value: kind },
        ],
        note: 'It leaves the dropdowns. Every document that already used it keeps working, and it can be switched back on.',
        payload: { kind, id: row.id, name: row.name },
      }
    },
    commit: async ({ payload }, ctx) => {
      const kind = String(payload.kind)
      const delegate = prisma[kind as 'item'] as unknown as {
        findUnique: (a: unknown) => Promise<unknown>
        update: (a: unknown) => Promise<unknown>
      }
      const before = await delegate.findUnique({ where: { id: payload.id } })
      const after = await delegate.update({ where: { id: payload.id }, data: { isActive: false } })
      await auditWrite(ctx, 'masters', 'DELETE', kind[0].toUpperCase() + kind.slice(1), String(payload.id), before, after)
      return { saved: true, message: `${payload.name} deactivated.` }
    },
  },

  {
    tool: {
      name: 'create_requisition',
      description:
        'Raise a material requisition — a department asking the store for material. It is raised waiting for approval; somebody else approves it and the store issues it.',
      needs: 'inventory:create',
      gather: [
        'which department is asking — call get_options with departments and offer the list',
        'which store it comes from — call get_options with warehouses and offer the list',
        'what is wanted and how much of each',
        'what it is for',
      ],
      parameters: {
        type: 'object',
        properties: {
          department: { type: 'string', description: 'Department asking, e.g. Cutting' },
          warehouse: { type: 'string', description: 'Store to draw from, e.g. Fabric Godown' },
          items: {
            type: 'string',
            description:
              'What is wanted, as "item x quantity", separated by semicolons. e.g. "FAB-COT-001 x 400; Poly Cotton Thread White x 5"',
          },
          purpose: { type: 'string', description: 'What it is for' },
          ...CONFIRM_PARAM,
        },
        required: [],
      },
    },
    gate: AI_GATE.change,
    build: async (a) => {
      await require_(a, [
        { field: 'department', question: 'Which department is asking?', choices: fromDb.departments },
        { field: 'warehouse', question: 'Which store should it come from?', choices: fromDb.warehouses },
        { field: 'items', question: 'What is wanted, and how much of each?' },
      ])

      const department = await matchByName(
        await prisma.department.findMany({ where: { isActive: true } }),
        String(a.department),
      )
      if (!department) throw new Error(`No department called "${a.department}".`)

      const warehouse = await matchByName(
        await prisma.warehouse.findMany({ where: { isActive: true } }),
        String(a.warehouse),
      )
      if (!warehouse) throw new Error(`No store called "${a.warehouse}".`)
      if (warehouse.purpose === 'SAMPLING')
        throw new Error(
          `${warehouse.name} is a sample store: what is bought for samples is issued by Sampling, not on a requisition. Name a general store.`,
        )

      const chunks = String(a.items)
        .split(';')
        .map((c) => c.trim())
        .filter(Boolean)
      if (chunks.length === 0) throw new Error('No items given.')

      const lines = []
      for (const chunk of chunks) {
        const match = chunk.match(/^(.*?)\s*[x×*]\s*([\d.]+)\s*\w*$/i)
        if (!match) throw new Error(`Could not read "${chunk}". Write it as "item x quantity".`)
        const qty = Number(match[2])
        if (!(qty > 0)) throw new Error(`"${chunk}" has no quantity.`)
        // Asked for by colour and size: a parent holds no stock to issue.
        const item = await findItem(match[1].trim(), { stockable: true })
        lines.push({ itemId: item.id, name: item.name, code: item.code, qty })
      }
      // Said before anything is confirmed: no 2.5 cartons, the same rule as the screen.
      try {
        await assertQtyFitsUnits(prisma, lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Asked for' })))
      } catch (e) {
        throw new Error(e instanceof Error ? e.message : String(e))
      }

      return {
        title: 'Raise a material requisition',
        fields: [
          { label: 'Department', value: department.name },
          { label: 'From', value: warehouse.name },
          ...lines.map((l) => ({ label: l.name, value: `${l.qty}` })),
        ],
        note: 'It will wait for someone else to approve it before the store can issue anything.',
        payload: {
          departmentId: department.id,
          warehouseId: warehouse.id,
          purpose: has(a.purpose) ? String(a.purpose) : null,
          lines,
        },
      }
    },
    commit: async ({ payload }, ctx) => {
      const lines = payload.lines as Array<{ itemId: string; qty: number }>
      const mr = await prisma.$transaction(async (tx) => {
        // The same rule a requisition raised on the screen meets (createRequisition).
        await assertGeneralStores(
          tx,
          [String(payload.warehouseId)],
          'Ask for material from a general store; Sampling issues what it bought itself.',
        )
        await assertQtyFitsUnits(tx, lines.map((l) => ({ itemId: l.itemId, qty: l.qty, what: 'Asked for' })))
        // An item given variants between the preview and the yes is refused here.
        await assertNoVariantParents(tx, lines.map((l) => l.itemId))
        const mrNumber = await nextDocumentNumber(tx, 'MR')
        return tx.materialRequisition.create({
          data: {
            mrNumber,
            departmentId: String(payload.departmentId),
            raisedById: ctx.userId,
            notes: (payload.purpose as string | null) ?? 'Raised through the assistant',
            lines: {
              create: lines.map((l) => ({
                itemId: l.itemId,
                requestedQty: l.qty,
                warehouseId: String(payload.warehouseId),
                purpose: (payload.purpose as string | null) ?? null,
              })),
            },
          },
        })
      })

      await auditWrite(ctx, 'inventory', 'CREATE', 'MaterialRequisition', mr.id, undefined, mr)
      return { saved: true, message: `${mr.mrNumber} raised. It is waiting for someone else to approve it.` }
    },
  },

  {
    tool: {
      name: 'decide_document',
      description:
        'Approve or refuse a sales order or material requisition that is waiting. Purchase orders have no approval step. Find the number with get_pending_approvals first.',
      needs: null,
      parameters: {
        type: 'object',
        properties: {
          number: { type: 'string', description: 'The document number, e.g. SO-2627-0001' },
          decision: { type: 'string', description: 'What to do', enum: ['approve', 'reject'] },
          reason: { type: 'string', description: 'Why it is being refused. Required to refuse.' },
          ...CONFIRM_PARAM,
        },
        required: ['number', 'decision'],
      },
    },
    gate: AI_GATE.decide,
    build: async (a) => {
      const doc = await findDocument(String(a.number))
      const decision = String(a.decision)
      if (decision === 'reject' && !has(a.reason)) {
        throw new Error('A refusal needs a reason. What should it say?')
      }
      return {
        title: `${decision === 'approve' ? 'Approve' : 'Refuse'} ${doc.number}`,
        fields: [
          { label: 'Document', value: doc.describe },
          ...(decision === 'reject' ? [{ label: 'Reason', value: String(a.reason) }] : []),
        ],
        note: 'This cannot be undone.',
        payload: { number: doc.number, decision, reason: has(a.reason) ? String(a.reason) : null },
      }
    },
    commit: async ({ payload }, ctx) => {
      // Re-read rather than trusting the preview: somebody may have approved it
      // on the web in the seconds between being shown this and agreeing to it.
      const doc = await findDocument(String(payload.number))
      const approve = payload.decision === 'approve'

      // The permission depends on which document it turned out to be, so it
      // cannot be declared on the tool. Checked here, against the same module
      // the screen would check.
      if (!ctx.can(`${doc.module}:approve`)) {
        throw new Error(`Your role cannot approve ${doc.module} documents.`)
      }
      if (approve && doc.raisedById && doc.raisedById === ctx.userId) {
        throw new Error('You raised this one, so somebody else has to approve it.')
      }

      const after = await doc.decide(approve, ctx.userId, payload.reason as string | null)
      await auditWrite(
        ctx,
        doc.module,
        approve ? 'APPROVE' : 'REJECT',
        doc.entityType,
        doc.id,
        doc.before,
        after,
      )
      return { saved: true, message: `${doc.number} ${approve ? 'approved' : 'refused'}.` }
    },
  },
]

/** One waiting document: a sales order or a requisition. Purchase orders are never approved. */
async function findDocument(number: string) {
  const trimmed = number.trim()

  const so = await prisma.salesOrder.findFirst({
    where: { soNumber: like(trimmed) },
    include: { customer: { select: { name: true } } },
  })
  if (so) {
    return {
      id: so.id,
      number: so.soNumber,
      module: 'sales',
      entityType: 'SalesOrder',
      raisedById: so.createdById,
      before: so,
      describe: `${so.customer.name}, ₹${Number(so.totalAmount).toLocaleString('en-IN')}`,
      // The same rules the Pending Approvals screen goes through: draft only,
      // and a customer over their credit limit is released with a reason —
      // which is asked for on that screen, not taken from a chat.
      decide: async (approve: boolean, userId: string, reason: string | null) => {
        try {
          const { after } = approve
            ? await approveSalesOrder(so.id, userId)
            : await rejectSalesOrder(so.id, userId, reason ?? 'No reason given')
          return after
        } catch (err) {
          if (err instanceof AppError && err.code === 'CREDIT_HOLD') {
            throw new Error(
              `${err.message} Approve it from Pending Approvals on the dashboard, where the reason is asked for.`,
            )
          }
          throw err
        }
      },
    }
  }

  const mr = await prisma.materialRequisition.findFirst({
    where: { mrNumber: like(trimmed) },
    include: { department: { select: { name: true } }, lines: true },
  })
  if (mr) {
    return {
      id: mr.id,
      number: mr.mrNumber,
      module: 'inventory',
      entityType: 'MaterialRequisition',
      raisedById: mr.raisedById,
      before: mr,
      describe: `${mr.department.name}, ${mr.lines.length} item${mr.lines.length === 1 ? '' : 's'}`,
      decide: async (approve: boolean, userId: string, reason: string | null) => {
        // Every material still waiting, by the requisitions screen's own rules (29 Dec 2026: a status on each
        // material). The assistant's gate has already refused a raiser approving their own.
        const by = { id: userId, superAdmin: true }
        await prisma.$transaction((tx) => (approve ? approveRequisition(tx, mr.id, {}, by) : refuseRequisition(tx, mr.id, reason ?? 'Refused through the assistant', by)), {
          timeout: 30_000,
        })
        return prisma.materialRequisition.findUniqueOrThrow({ where: { id: mr.id } })
      },
    }
  }

  throw new Error(`No document numbered "${number}".`)
}

// ── What the rest of the system uses ────────────────────────────────────────

export const WRITE_TOOLS: ErpTool[] = WRITES.map((w) => w.tool)

export const isWriteTool = (name: string): boolean => WRITES.some((w) => w.tool.name === name)

/**
 * Which writes this person may do.
 *
 * Two gates, and both have to open: the chat switch (ai:create to change
 * things, ai:approve to decide them) and the module permission the same act
 * would need on the screen. A role with masters:create but no ai:create can add
 * suppliers at a desk and not from a corridor — a real distinction a mill owner
 * might want to draw, and one they draw for themselves in Settings → Roles.
 */
export function writeToolsFor(role: string, permissions: string[]): ErpTool[] {
  const can = (p: string) => isSuperRole(role) || grantsAllowKey(permissions, p)

  return WRITES.filter((w) => can(w.gate) && (!w.tool.needs || can(w.tool.needs))).map(
    (w) => w.tool,
  )
}

/**
 * Runs a write: describe on the first ask, save on the second.
 *
 * Errors come back as answers rather than exceptions, because a refusal is
 * something the assistant should relay — "that matches two suppliers, which
 * one?" belongs in the conversation, not in a red banner.
 */
export async function runWriteTool(
  name: string,
  args: Args,
  ctx: WriteContext,
): Promise<unknown> {
  const write = WRITES.find((w) => w.tool.name === name)
  if (!write) return { error: `There is no tool called ${name}.` }

  if (!ctx.can(write.gate)) {
    return {
      error:
        write.gate === AI_GATE.decide
          ? `${ctx.userName}'s role cannot approve things through the assistant.`
          : `${ctx.userName}'s role cannot change records through the assistant.`,
    }
  }
  if (write.tool.needs && !ctx.can(write.tool.needs)) {
    return { error: `${ctx.userName}'s role is not allowed to do that.` }
  }

  const payload = given(args)
  logger.info(`AI write: ${name} ${JSON.stringify(payload)}`)

  try {
    // Build on both passes. Validating only on the way in would let a preview be
    // agreed to and then saved against a record that has since changed.
    const built = await write.build(args)

    const ticket_ = has(args.confirm)
      ? checkTicket(args.confirm, name, payload, ctx.userId, ctx.turnCount)
      : null

    // A ticket refused because the values moved is not a failure — it is the
    // check doing its job. Somebody added a phone number after seeing the card,
    // and what they agreed to is no longer what would be saved. So show the new
    // figures and ask again, rather than reporting a code that did not match.
    const valuesMoved = ticket_ !== null && !ticket_.ok && ticket_.reason.startsWith('The details have changed')

    if (!has(args.confirm) || valuesMoved) {
      const ticket = mintTicket(name, payload, ctx.userId, ctx.turnCount)
      const summary = asText(built)
      ctx.onProposal?.({
        tool: name,
        args: payload,
        ticket,
        summary,
        title: built.title,
        fields: built.fields,
        note: built.note,
      })
      return {
        nothingSavedYet: true,
        wouldDo: summary,
        confirm: ticket,
        instruction: valuesMoved
          ? 'The details moved since they last saw them, so this is a fresh card with the new values. Nothing has been saved. Say one short line — "The details changed, so here it is again — check it and press Confirm." Do NOT repeat the fields; they are on the card.'
          : 'Nothing has been saved. The person is being shown this as a card with a Confirm button, so do NOT repeat the fields — say one short line like "Here is what I will save — check it and press Confirm." You will be reminded of the confirm code on their next message.',
      }
    }

    if (!ticket_!.ok) return { error: ticket_!.reason }

    const result = await write.commit(built, ctx)
    ctx.onCommitted?.()
    logger.info(`AI write: ${name} confirmed by ${ctx.userName}`)
    return result
  } catch (err) {
    if (err instanceof NeedMore) {
      if (err.choices?.length) {
        ctx.onQuestion?.({ question: err.question, choices: err.choices })
      }
      return {
        askNext: err.field,
        question: err.question,
        ...(err.choices?.length ? { choicesShownAsButtons: err.choices } : {}),
        instruction: err.choices?.length
          ? 'Say the question as one short line. The choices are already on screen as buttons — do NOT list them in your reply.'
          : 'Say the question as one short line.',
      }
    }
    return { error: (err as Error).message }
  }
}
