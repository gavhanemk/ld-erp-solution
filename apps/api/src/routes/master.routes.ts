import { compareBomLines, type BomComparableLine, type ItemGroup } from '@ld-erp/shared'
import { DOC_PREFIX_PATTERN, DOC_PREFIX_RULE } from '../lib/brandNumber'
import { Router } from 'express'
import type { Prisma } from '@prisma/client'
import { z, ZodError } from 'zod'
import { prisma } from '@ld-erp/database'
import { samplingEnabled } from '../lib/pilot'
import { crudRouter, type DeleteUse } from '../lib/crud'
import { highestCodeNumber, nextBrandCode, nextMasterCode, peekStyleCode } from '../lib/masterCode'
import { createRouting, deleteRouting, bomFabrics, fabricStock, routingInclude, updateRouting } from '../services/routing.service'
import { similarRoutings } from '../services/routingSimilarity.service'
import { styleOrderStages } from '../services/styleOrders.service'
import { routingsByStyle } from '../services/routingOverview.service'
import { garmentTypes } from '../services/garmentType.service'
import { tableOf, usesOfRecord } from '../lib/recordUses'
import * as routingImport from '../services/routingImport.service'
import { deletedRoutings, restoreRouting } from '../services/routingRestore.service'
import { buildTemplate, itemWorkbook, newCounts, planImport, readSheet, runImport } from '../services/itemImport.service'
import * as categoryImport from '../services/categoryImport.service'
import { categoryGroupOnSave, groupOfCategory, itemGroupTree } from '../services/itemGroups.service'
import { issueModeOnSave, packUnitOnSave } from '../services/package.service'
import * as styleImport from '../services/styleImport.service'
import * as customerImport from '../services/customerImport.service'
import * as supplierImport from '../services/supplierImport.service'
import * as brokerImport from '../services/brokerImport.service'
import * as locationImport from '../services/locationImport.service'
import * as workstationImport from '../services/workstationImport.service'
import { checkRegistration, fromGstin, stateName } from '../lib/gstStates'
import { writeAuditLog } from '../lib/audit'
import { bomByColour, bomColourless, bomColoursOf, bomForAnyColour, coloursOverlap, lineColoursFor, linesForColour, wrongColourLines } from '../lib/bomColours'
import { BOM_STATUSES, bomListWhere, type BomFacet } from '../lib/bomList'
import { findHsn, loadHsnIndex, withHsnRates } from '../lib/hsn'
import { hsnUses } from '../lib/hsnUses'
import { AppError } from '../middleware/errorHandler'
import { isAdmin, maySeeCosts, requireAnyPermission, requirePermission, userCan, type AuthRequest } from '../middleware/auth'
import { OFFERING_STORE_IDS } from '../services/availability.service'
import { auditExtended, auditSwitched, coloursOf, fgColourValues, itemAfterSave, itemBeforeSave, itemInclude, itemUniqueScope, ITEM_UNIQUE_FIELDS, saveNewItem } from '../lib/itemMaster'
import { assertNoVariantParents, canBecomeParent, changeVariants, deleteVariant, ensureStandardParameters, followValueName, nextValueCode, parametersOfCategory, variantsOf } from '../lib/variants'
import { isFabricCategory, ITEM_SHADE, itemShadeText } from '../lib/fabric'
import { bomNotYetApprovable } from '../lib/styleStage'
import { styleColourRows, withStyleSummary } from '../lib/styleSummary'
import { colourCheck, colourMaster, useMasterSpelling } from '../lib/styleColours'
import {
  addUsedOnStyles,
  bomFabricSuggestion,
  dropdownValueOnSave,
  isStyleList,
  renameStyleListValue,
  STYLE_LISTS,
  STYLE_LIST_KEYS,
  styleFabricItems,
  usedOnStyles,
} from '../lib/styleLists'
import { onStyles, saveWashCareOption, someCodes, stylesWithWashCare } from '../lib/washCare'
import { ensureJobWorkerStore } from '../services/jobWork/stores'
import { bomHistory } from '../services/bomHistory.service'
import { createStyleRecord, newStyleRoutingSchema, prepareStyleInput, styleInclude, type NewStyleRouting } from '../lib/styleSave'
import { parameterValueClash } from '../lib/parameterValues'
import { trackedRoutings } from '../services/styleTrack.service'
import {
  assertVersionFree,
  bomName,
  bomColoursName,
  colourCostRows,
  costBom,
  materialByColour,
  priceBomLines,
  priceFromMargin,
  rethrowVersionClash,
  round,
  toLineCreate,
  versionClash,
  type IncomingBomLine,
  type IncomingCostLine,
} from '../services/bom.service'
import {
  bomPriceSchema,
  bomColourPriceSchema,
  copyBomSchema,
  createBomSchema,
  createBrandSchema,
  createBrokerSchema,
  createTransporterSchema,
  createSalespersonSchema,
  createEmployeeSchema,
  updateEmployeeSchema,
  createLossReasonSchema,
  createChargeTypeSchema,
  createCustomerSchema,
  createDepartmentSchema,
  createItemCategorySchema,
  createItemSchema,
  createMachineSchema,
  createOperationSchema,
  createJobWorkRateSchema,
  updateJobWorkRateSchema,
  createRoutingSchema,
  routingSimilaritySchema,
  createSizeGroupSchema,
  createSizeSchema,
  createStyleSchema,
  createSupplierSchema,
  createUomSchema,
  createHsnCodeSchema,
  createDropdownValueSchema,
  updateDropdownValueSchema,
  createMeasurementParameterSchema,
  updateMeasurementParameterSchema,
  createBankAccountSchema,
  createWarehouseSchema,
  createWorkstationSchema,
  createContractorSchema,
  updateContractorSchema,
  updateBomSchema,
  updateBrandSchema,
  updateBrokerSchema,
  updateTransporterSchema,
  updateSalespersonSchema,
  updateLossReasonSchema,
  updateChargeTypeSchema,
  updateCompanySchema,
  updateCustomerSchema,
  updateDepartmentSchema,
  updateItemCategorySchema,
  updateItemSchema,
  updateMachineSchema,
  updateOperationSchema,
  updateRoutingSchema,
  updateSizeGroupSchema,
  updateSizeSchema,
  sizeRunSchema,
  updateStyleSchema,
  updateSupplierSchema,
  updateUomSchema,
  updateHsnCodeSchema,
  updateBankAccountSchema,
  updateWarehouseSchema,
  updateWorkstationSchema,
  gstin,
  stateCode,
  BOM_COLOURS_MAX,
} from '../schemas/master.schemas'

const ITEM_GROUPS = new Set(['RAW_MATERIALS', 'SEMI_FINISHED', 'FINISHED_GOODS', 'FIXED_ASSETS', 'EXPENSES'])

const ITEM_TYPES = new Set([
  'RAW_MATERIAL',
  'SEMI_FINISHED',
  'FINISHED_GOOD',
  'CONSUMABLE',
  'PACKING_MATERIAL',
  'TRIM',
  'FIXED_ASSET',
])

/** A filter on an optional link, where the choice 'none' means "not set". */
const noneOr = (field: string) => (values: string[]) => {
  const ids = values.filter((v) => v !== 'none')
  const or: Record<string, unknown>[] = []
  if (ids.length) or.push({ [field]: { in: ids } })
  if (values.includes('none')) or.push({ [field]: null })
  return { OR: or }
}

/**
 * Everything that can point at a department, and what deleting the
 * department does to it. An item or a BOM line may have no department, so
 * it is left blank. The rest must have one (a requisition has to say who
 * asked), so they move to the department the person picks. A sample's
 * making step and material line keep the department they were planned and
 * made with: the record of how the sample was made, which its costing and
 * handover read later, so a department they name is not deleted.
 */
const DEPARTMENT_USES: Record<string, DeleteUse> = {
  items: { one: 'item', many: 'items', model: 'item', field: 'departmentId', then: 'blank' },
  itemCategories: { one: 'item category', many: 'item categories', model: 'itemCategory', field: 'departmentId', then: 'blank' },
  bomLines: { one: 'BOM line', many: 'BOM lines', model: 'bOMLine', field: 'departmentId', then: 'blank' },
  workstations: { one: 'workstation', many: 'workstations', model: 'workstation', field: 'departmentId', then: 'move' },
  operations: { one: 'operation', many: 'operations', model: 'operation', field: 'departmentId', then: 'move' },
  requisitions: { one: 'requisition', many: 'requisitions', model: 'materialRequisition', field: 'departmentId', then: 'move' },
  employees: { one: 'employee', many: 'employees', model: 'employee', field: 'departmentId', then: 'move' },
  machines: { one: 'machine', many: 'machines', model: 'machine', field: 'departmentId', then: 'move' },
  routingSteps: { one: 'routing step', many: 'routing steps', model: 'routingStep', field: 'departmentId', then: 'move' },
  productionEntries: { one: 'production entry', many: 'production entries', model: 'productionEntry', field: 'departmentId', then: 'move' },
  sampleStages: { one: 'sample making step', many: 'sample making steps', then: 'refuse' },
  sampleMaterials: { one: 'sample material line', many: 'sample material lines', then: 'refuse' },
}

/*
 * What uses a unit. A unit added by mistake ("Mtrs" beside Meter) can be
 * deleted, its items moved to the right one; a challan already printed in it
 * keeps it.
 */
const UOM_USES: Record<string, DeleteUse> = {
  items: { one: 'item', many: 'items', model: 'item', field: 'uomId', then: 'move' },
  challanLines: { one: 'delivery challan line', many: 'delivery challan lines', then: 'refuse' },
  // Packs items are bought in, and the purchase lines counted in them.
  itemUnits: { one: 'item bought in it', many: 'items bought in it', then: 'refuse' },
  enquiryLines: { one: 'purchase enquiry line', many: 'purchase enquiry lines', then: 'refuse' },
  poLines: { one: 'purchase order line', many: 'purchase order lines', then: 'refuse' },
  grnLines: { one: 'goods receipt line', many: 'goods receipt lines', then: 'refuse' },
  billLines: { one: 'purchase bill line', many: 'purchase bill lines', then: 'refuse' },
  returnLines: { one: 'purchase return line', many: 'purchase return lines', then: 'refuse' },
  noteLines: { one: 'purchase note line', many: 'purchase note lines', then: 'refuse' },
}

const router = Router()
const MODULE = 'masters'
/**
 * A sample's style is made on the Masters style form (14 Dec 2026) by people
 * with Sampling rights alone: the lists that form reads are theirs to read.
 */
const SAMPLE_STYLE_MAKERS: Array<[string, string]> = [
  ['sampling', 'create'],
  ['sampling', 'edit'],
]
const readStyleForm = requireAnyPermission([[MODULE, 'view'], ...SAMPLE_STYLE_MAKERS])

/**
 * A filter on a typed-in column (a style's season, a customer's state): the
 * exact values picked, and 'none' for the records with nothing typed.
 */
const textFilter = (field: string) => ({
  where: (v: string[]) => {
    const values = v.filter((x) => x !== 'none')
    const or: Record<string, unknown>[] = []
    if (values.length) or.push({ [field]: { in: values } })
    if (v.includes('none')) or.push({ [field]: null }, { [field]: '' })
    return { OR: or }
  },
  facets: [field],
})

/** A yes/no filter on a boolean column, counted by the same group-by. */
const flagFilter = (field: string) => ({
  where: (v: string[]) =>
    v.includes('true') && v.includes('false') ? {} : { [field]: v.includes('true') },
  facets: [field],
})

/** The body every spreadsheet import posts: the file, and whether to go ahead. */
const importBody = z.object({
  fileName: z.string().min(1).max(200),
  /** The file itself, base64. */
  file: z.string().min(1),
  confirm: z.boolean().optional(),
})

/**
 * Warehouses, departments and brands all hang off the company. There is exactly
 * one company row per install, so the UI should never ask which — the id is
 * filled in here instead.
 */
async function currentCompanyId(): Promise<Record<string, unknown>> {
  const company = await prisma.company.findFirst({ select: { id: true } })
  if (!company) {
    throw new AppError(
      'Company profile is not set up yet. Seed the database first.',
      409,
      'NO_COMPANY',
    )
  }
  return { companyId: company.id }
}

// ─────────────────────────────────────────────────────────────
// Straightforward masters — the factory covers list/get/create/update/delete
// ─────────────────────────────────────────────────────────────

/*
 * Customers from a spreadsheet, as items and styles: check first, then all
 * or nothing. New customers only; one already there is skipped. Ahead of the
 * CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/customers/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await customerImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'customers-with-current-list.xlsx' : 'customers-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/customers/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await customerImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await customerImport.planImport(rows)
  const summary = {
    rows: plans.length,
    newCustomers: plans.filter((p) => p.create).length,
    existing: plans.filter((p) => p.plan.customer === 'existing').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const created = await customerImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'CustomerImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} new ${created.length === 1 ? 'customer' : 'customers'}.`
      : 'Nothing to import: every customer is already in the system.',
    data: { summary, created },
  })
})

router.use(
  '/customers',
  crudRouter({
    model: 'customer',
    module: MODULE,
    entityType: 'Customer',
    createSchema: createCustomerSchema,
    updateSchema: updateCustomerSchema,
    // No two with the same name (ignoring capitals and spaces), nor the same GSTIN.
    uniqueFields: ['name', 'gstin'],
    searchFields: ['name', 'code', 'gstin', 'phone', 'email', 'billingCity'],
    sortableFields: ['name', 'code', 'createdAt', 'creditLimit'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { broker: { select: { id: true, name: true } } },
    filters: {
      type: { where: (v) => ({ type: { in: v } }), facets: ['type'] },
      billingState: textFilter('billingState'),
      billingCity: textFilter('billingCity'),
      creditDays: {
        where: (v) => ({ creditDays: { in: v.map(Number).filter(Number.isFinite) } }),
        facets: ['creditDays'],
      },
      // Registered for GST or not: decides whether an invoice carries a GSTIN.
      gst: {
        where: (v) =>
          v.includes('registered') && v.includes('unregistered')
            ? {}
            : v.includes('registered')
              ? { AND: [{ gstin: { not: null } }, { gstin: { not: '' } }] }
              : { OR: [{ gstin: null }, { gstin: '' }] },
        facets: ['gst'],
      },
      brokerId: {
        where: (v) => {
          const ids = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (ids.length) or.push({ brokerId: { in: ids } })
          if (v.includes('none')) or.push({ brokerId: null })
          return { OR: or }
        },
        facets: ['brokerId'],
      },
      isBlacklisted: flagFilter('isBlacklisted'),
    },
    facets: ['type', 'billingState', 'billingCity', 'creditDays', 'gst', 'brokerId', 'isBlacklisted'],
    customFacets: {
      gst: async (where) => {
        const [registered, unregistered] = await Promise.all([
          prisma.customer.count({ where: { AND: [where, { gstin: { not: null } }, { gstin: { not: '' } }] } }),
          prisma.customer.count({ where: { AND: [where, { OR: [{ gstin: null }, { gstin: '' }] }] } }),
        ])
        return { registered, unregistered }
      },
    },
    exportSheet: {
      fileName: 'customers',
      build: (rows) => customerImport.customerWorkbook(rows, false),
    },
  }),
)

// ─────────────────────────────────────────────────────────────
// Supplier addresses — a supplier can bill from more than one place
//
// Declared above the `/suppliers` CRUD mount on purpose. `router.use` matches
// on a prefix, so mounted after it these paths would be handed to the CRUD
// router, which would read "cmxyz/addresses" as an id and answer 404.
// ─────────────────────────────────────────────────────────────

const supplierAddressFields = z.object({
  label: z.string().max(60).optional().nullable(),
  address: z.string().min(1, 'The address cannot be empty').max(400),
  city: z.string().max(80).optional().nullable(),
  state: z.string().max(80).optional().nullable(),
  stateCode,
  pincode: z.string().max(10).optional().nullable(),
  country: z.string().max(60).optional().nullable(),
  // Validated like the supplier's own, because the default address's GSTIN
  // is copied onto the supplier: "JUNK" used to get there this way.
  gstin: gstin.optional().nullable(),
  /** Makes this the one a new order is offered first, and demotes the others. */
  isDefault: z.boolean().optional(),
})

type AddressIn = Partial<z.infer<typeof supplierAddressFields>>
const checkAddress = (v: AddressIn, ctx: z.RefinementCtx) =>
  checkRegistration({ gstin: v.gstin, stateCode: v.stateCode }, { stateCode: 'stateCode' }, ctx)
const fillAddress = <T extends AddressIn>(v: T): T => {
  const stateCode = v.stateCode || fromGstin(v.gstin)?.stateCode || v.stateCode
  return stateCode ? { ...v, stateCode, state: stateName(stateCode) ?? v.state } : v
}
const supplierAddressSchema = supplierAddressFields.superRefine(checkAddress).transform(fillAddress)
const supplierAddressUpdateSchema = supplierAddressFields
  .partial()
  .superRefine(checkAddress)
  .transform(fillAddress)

router.get(
  '/suppliers/:id/addresses',
  requirePermission(MODULE, 'view'),
  async (req: AuthRequest, res) => {
    const supplier = await prisma.supplier.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    })
    if (!supplier) throw new AppError('Supplier not found', 404, 'NOT_FOUND')

    const rows = await prisma.supplierAddress.findMany({
      where: { supplierId: req.params.id, isActive: true },
      // The default first, then oldest first, so the list does not reshuffle
      // itself every time somebody adds one.
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    })
    res.json({ success: true, data: rows })
  }
)

/**
 * Adds an address to a supplier.
 *
 * This is what "Add new address" on the purchase order form calls, and the
 * point of it is that the address is kept: it goes on the supplier master, so
 * the next order to that supplier offers it too, rather than living on one
 * order as typed text.
 */
router.post(
  '/suppliers/:id/addresses',
  requirePermission(MODULE, 'create'),
  async (req: AuthRequest, res) => {
    const supplier = await prisma.supplier.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true, address: true },
    })
    if (!supplier) throw new AppError('Supplier not found', 404, 'NOT_FOUND')

    const data = supplierAddressSchema.parse(req.body)

    const created = await prisma.$transaction(async (tx) => {
      const existing = await tx.supplierAddress.count({
        where: { supplierId: supplier.id, isActive: true },
      })

      // The first address a supplier gets is its default whether or not
      // anybody said so — otherwise the form has a list with nothing marked.
      const beDefault = data.isDefault === true || existing === 0

      if (beDefault) {
        await tx.supplierAddress.updateMany({
          where: { supplierId: supplier.id, isDefault: true },
          data: { isDefault: false },
        })
      }

      const row = await tx.supplierAddress.create({
        data: {
          supplierId: supplier.id,
          label: data.label?.trim() || null,
          address: data.address.trim(),
          city: data.city?.trim() || null,
          state: data.state?.trim() || null,
          stateCode: data.stateCode?.trim() || null,
          pincode: data.pincode?.trim() || null,
          country: data.country?.trim() || 'India',
          gstin: data.gstin?.trim() || null,
          isDefault: beDefault,
        },
      })

      /*
       * The flat fields on the supplier are kept in step when this becomes the
       * default.
       *
       * Those columns are read all over the ERP — the printed order, the bill,
       * the supplier list — and rewriting every one of those to look up an
       * address row is a much larger change than this. So the default address
       * is mirrored back, and the supplier's own fields go on meaning "the
       * address we use for this supplier".
       */
      if (beDefault) {
        await tx.supplier.update({
          where: { id: supplier.id },
          data: {
            address: row.address,
            city: row.city,
            state: row.state,
            stateCode: row.stateCode,
            pincode: row.pincode,
            ...(row.gstin ? { gstin: row.gstin } : {}),
          },
        })
      }

      return row
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'SupplierAddress',
      entityId: created.id,
      after: created,
    })

    res.status(201).json({
      success: true,
      data: created,
      message: `Address added to ${supplier.name}.`,
    })
  }
)

/** Edits one. The same mirroring applies when it is the default. */
router.patch(
  '/suppliers/:supplierId/addresses/:id',
  requirePermission(MODULE, 'edit'),
  async (req: AuthRequest, res) => {
    const before = await prisma.supplierAddress.findUnique({ where: { id: req.params.id } })
    if (!before || before.supplierId !== req.params.supplierId) {
      throw new AppError('Address not found', 404, 'NOT_FOUND')
    }

    const data = supplierAddressUpdateSchema.parse(req.body)

    const after = await prisma.$transaction(async (tx) => {
      if (data.isDefault === true) {
        await tx.supplierAddress.updateMany({
          where: { supplierId: before.supplierId, isDefault: true },
          data: { isDefault: false },
        })
      }

      const row = await tx.supplierAddress.update({
        where: { id: before.id },
        data: {
          ...(data.label !== undefined ? { label: data.label?.trim() || null } : {}),
          ...(data.address !== undefined ? { address: data.address.trim() } : {}),
          ...(data.city !== undefined ? { city: data.city?.trim() || null } : {}),
          ...(data.state !== undefined ? { state: data.state?.trim() || null } : {}),
          ...(data.stateCode !== undefined ? { stateCode: data.stateCode?.trim() || null } : {}),
          ...(data.pincode !== undefined ? { pincode: data.pincode?.trim() || null } : {}),
          ...(data.country !== undefined ? { country: data.country?.trim() || 'India' } : {}),
          ...(data.gstin !== undefined ? { gstin: data.gstin?.trim() || null } : {}),
          ...(data.isDefault !== undefined ? { isDefault: data.isDefault } : {}),
        },
      })

      if (row.isDefault) {
        await tx.supplier.update({
          where: { id: row.supplierId },
          data: {
            address: row.address,
            city: row.city,
            state: row.state,
            stateCode: row.stateCode,
            pincode: row.pincode,
            ...(row.gstin ? { gstin: row.gstin } : {}),
          },
        })
      }

      return row
    })

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'SupplierAddress',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, data: after, message: 'Address saved.' })
  }
)

/*
 * Suppliers from a spreadsheet, as customers: check first, then all or
 * nothing. New suppliers only; one already there is skipped. Ahead of the
 * CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/suppliers/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await supplierImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'suppliers-with-current-list.xlsx' : 'suppliers-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

/**
 * "Create store" for a job worker (docs/15, D5): the store standing for their
 * floor, made in one step from the supplier, so Send out has somewhere — and
 * only one place — to send their goods.
 */
router.post('/suppliers/:id/job-work-store', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { distanceKm } = z
    .object({ distanceKm: z.number().min(0, 'A distance cannot be negative').max(5000, 'That distance looks like a typo').optional().nullable() })
    .parse(req.body ?? {})
  const supplier = await prisma.supplier.findUnique({
    where: { id: req.params.id },
    select: { id: true, name: true, jobWorkStores: { where: { isActive: true }, select: { name: true } } },
  })
  if (!supplier) throw new AppError('That supplier does not exist', 404, 'NOT_FOUND')
  await assertJobWorkerFor(supplier.id, `A store for ${supplier.name}`)
  if (supplier.jobWorkStores.length) {
    throw new AppError(
      `${supplier.name} already has a store: ${supplier.jobWorkStores.map((s) => s.name).join(', ')}. Send their goods there, or add another in Masters → Warehouses.`,
      409,
      'HAS_STORE',
    )
  }
  // Made the same way as on saving a job worker and on their first send (services/jobWork/stores), audit row included.
  const made = await prisma.$transaction((tx) => ensureJobWorkerStore(tx, supplier.id, { userId: req.user?.id, distanceKm: distanceKm ?? null, why: 'Create store on their supplier form' }))
  if (!made.made) throw new AppError(`${supplier.name} already has a store: ${made.name}. Send their goods there, or add another in Masters → Warehouses.`, 409, 'HAS_STORE')
  const store = await prisma.warehouse.findUniqueOrThrow({ where: { id: made.id } })
  res.status(201).json({ success: true, message: `${store.name} made. Goods sent to ${supplier.name} go there.`, data: store })
})

router.post('/suppliers/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await supplierImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await supplierImport.planImport(rows)
  const summary = {
    rows: plans.length,
    newSuppliers: plans.filter((p) => p.create).length,
    existing: plans.filter((p) => p.plan.supplier === 'existing').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const created = await supplierImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'SupplierImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} new ${created.length === 1 ? 'supplier' : 'suppliers'}.`
      : 'Nothing to import: every supplier is already in the system.',
    data: { summary, created },
  })
})

router.use(
  '/suppliers',
  crudRouter({
    model: 'supplier',
    module: MODULE,
    entityType: 'Supplier',
    createSchema: createSupplierSchema,
    updateSchema: updateSupplierSchema,
    // No two with the same name (ignoring capitals and spaces), nor the same GSTIN.
    uniqueFields: ['name', 'gstin'],
    searchFields: ['name', 'code', 'gstin', 'phone', 'email', 'city'],
    sortableFields: ['name', 'code', 'createdAt', 'rating', 'leadTimeDays'],
    defaultSort: { field: 'name', order: 'asc' },
    filters: {
      category: { where: (v) => ({ category: { in: v } }), facets: ['category'] },
      state: textFilter('state'),
      city: textFilter('city'),
      creditDays: {
        where: (v) => ({ creditDays: { in: v.map(Number).filter(Number.isFinite) } }),
        facets: ['creditDays'],
      },
      rating: {
        where: (v) => {
          const stars = v.filter((x) => x !== 'none').map(Number).filter(Number.isFinite)
          const or: Record<string, unknown>[] = []
          if (stars.length) or.push({ rating: { in: stars } })
          if (v.includes('none')) or.push({ rating: null })
          return { OR: or }
        },
        facets: ['rating'],
      },
      // Registered for GST or not: an unregistered supplier's order carries no GST.
      gst: {
        where: (v) =>
          v.includes('registered') && v.includes('unregistered')
            ? {}
            : v.includes('registered')
              ? { AND: [{ gstin: { not: null } }, { gstin: { not: '' } }] }
              : { OR: [{ gstin: null }, { gstin: '' }] },
        facets: ['gst'],
      },
      isPreferred: flagFilter('isPreferred'),
      isMsme: flagFilter('isMsme'),
      // The job worker pickers (orders, rate card, job work stores) ask for these only.
      isJobWorker: flagFilter('isJobWorker'),
    },
    facets: ['category', 'state', 'city', 'creditDays', 'rating', 'gst', 'isPreferred', 'isMsme'],
    customFacets: {
      gst: async (where) => {
        const [registered, unregistered] = await Promise.all([
          prisma.supplier.count({ where: { AND: [where, { gstin: { not: null } }, { gstin: { not: '' } }] } }),
          prisma.supplier.count({ where: { AND: [where, { OR: [{ gstin: null }, { gstin: '' }] }] } }),
        ])
        return { registered, unregistered }
      },
    },
    exportSheet: {
      fileName: 'suppliers',
      build: (rows) => supplierImport.supplierWorkbook(rows, false),
    },
    // A job worker gets their store as soon as they are saved as one (owner, 14 Dec 2026), so
    // nobody creates it by hand. The supplier is already saved: a store that cannot be made now
    // is made on their first send instead, so this never fails the save.
    afterSave: async (saved, _input, _before, req) => {
      if (saved.isJobWorker !== true || saved.isActive === false) return
      await prisma
        .$transaction((tx) => ensureJobWorkerStore(tx, saved.id, { userId: req.user?.id, why: 'saved as a job worker' }))
        .catch((err) => console.error(`[suppliers] store for job worker ${saved.id} not made now; made on their first send:`, err))
    },
  }),
)

// What an item is sent back with, its department from its category, and the
// finished-good rules live in lib/itemMaster, where a sample's quick-add of a
// material finds the same rules.

/*
 * The packs an item is bought in, besides its own unit: a box of 20 pcs, a
 * gross of 144. Saved as the whole list at once, from the item's "Bought in"
 * window. A purchase line keeps the size it was bought at, so changing one
 * here never changes an order or bill already made.
 */
const buyUnitsSchema = z.object({
  units: z
    .array(
      z.object({
        uomId: z.string().min(1, 'Choose the pack unit'),
        factor: z.coerce.number().positive('Say how many one pack holds').max(1_000_000),
        isDefault: z.boolean().optional().default(false),
      }),
    )
    .max(10, 'Up to 10 pack sizes'),
})

router.patch('/items/:id/buy-units', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = buyUnitsSchema.parse(req.body)
  const item = await prisma.item.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, uomId: true, uom: { select: { symbol: true } } } })
  if (!item) throw new AppError('Item not found', 404, 'NOT_FOUND')
  const ids = data.units.map((u) => u.uomId)
  if (ids.includes(item.uomId)) {
    throw new AppError(`${item.name} is already counted in ${item.uom.symbol}; a pack has to be another unit (a box, a gross).`, 400, 'SAME_UNIT')
  }
  if (new Set(ids).size !== ids.length) throw new AppError('The same pack unit is on the list twice.', 400, 'REPEATED_UNIT')
  if (data.units.filter((u) => u.isDefault).length > 1) throw new AppError('Only one pack can be the usual one.', 400, 'TWO_DEFAULTS')
  const units = await prisma.uOM.findMany({ where: { id: { in: ids } }, select: { id: true } })
  if (units.length !== ids.length) throw new AppError('One of those units does not exist.', 404, 'NOT_FOUND')

  const before = await prisma.itemUnit.findMany({ where: { itemId: item.id } })
  const after = await prisma.$transaction(async (tx) => {
    await tx.itemUnit.deleteMany({ where: { itemId: item.id, uomId: { notIn: ids } } })
    for (const u of data.units) {
      await tx.itemUnit.upsert({
        where: { itemId_uomId: { itemId: item.id, uomId: u.uomId } },
        create: { itemId: item.id, uomId: u.uomId, factor: u.factor, isDefault: u.isDefault },
        update: { factor: u.factor, isDefault: u.isDefault },
      })
    }
    return tx.itemUnit.findMany({ where: { itemId: item.id }, include: { uom: { select: { id: true, name: true, symbol: true, decimalPlaces: true } } } })
  })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'Item', entityId: item.id, before: { buyUnits: before }, after: { buyUnits: after } })
  res.json({ success: true, data: after, message: after.length ? `${item.name}: bought in ${after.map((u) => `${u.uom.symbol} of ${Number(u.factor)}`).join(', ')}.` : `${item.name}: bought in ${item.uom.symbol} only.` })
})

/*
 * How finely each unit is counted, and the few items counted differently
 * from their unit: what every quantity box on the screen checks against
 * before a save, so "2.5 cartons" is said beside the box rather than only
 * after the server refuses it. Open to anyone signed in — whoever types a
 * quantity needs it, and it says nothing about anybody's business.
 */
router.get('/qty-places', async (_req, res) => {
  const [units, items] = await Promise.all([
    prisma.uOM.findMany({ select: { id: true, symbol: true, decimalPlaces: true } }),
    prisma.item.findMany({ where: { decimalPlaces: { not: null } }, select: { id: true, decimalPlaces: true } }),
  ])
  res.json({
    success: true,
    data: {
      units: Object.fromEntries(units.map((u) => [u.symbol, u.decimalPlaces])),
      unitsById: Object.fromEntries(units.map((u) => [u.id, u.decimalPlaces])),
      items: Object.fromEntries(items.map((i) => [i.id, i.decimalPlaces])),
    },
  })
})

/*
 * The TDS sections, for the "usual TDS section" box on a supplier or an
 * expense head. Read-only here — they are set up in Settings — and shaped like
 * any other master list so the master forms can pick from it.
 */
router.get('/tds-sections', requirePermission(MODULE, 'view'), async (_req, res) => {
  const rows = await prisma.tdsSection.findMany({
    where: { isActive: true },
    orderBy: [{ section: 'asc' }, { label: 'asc' }],
  })
  const data = rows.map((s) => ({
    id: s.id,
    section: s.section,
    label: s.label,
    rate: Number(s.rate),
    name: `${s.section} — ${s.label} (${Number(s.rate)}%)`,
    isActive: s.isActive,
  }))
  res.json({
    success: true,
    data,
    pagination: { page: 1, limit: data.length, total: data.length, pages: 1 },
  })
})

/*
 * Items from a spreadsheet: the template to fill, and the filled sheet read
 * back. Posting without `confirm` only checks the sheet and says what each row
 * would do; with it, the whole sheet is written in one go. Ahead of the items
 * CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/items/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withItems = req.query.withItems === 'true'
  const buffer = await buildTemplate(withItems)
  const name = withItems ? 'items-with-current-list.xlsx' : 'items-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/items/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await planImport(rows)

  // Stock is the inventory's, so bringing it in needs the inventory's right too.
  const withStock = plans.some((p) => p.stock)
  if (withStock && !userCan(req.user, 'inventory', 'create')) {
    throw new AppError(
      'This sheet brings in stock, and your role cannot enter stock. Remove the stock columns, or ask someone from the store.',
      403,
      'NO_STOCK_RIGHT',
    )
  }

  // A new parent is one new item however many of its colours and sizes the sheet has; they are its variants.
  const counts = newCounts(plans)
  const summary = {
    rows: plans.length,
    newItems: counts.items,
    newVariants: counts.variants,
    existingItems: new Set(plans.filter((p) => p.plan.item === 'existing' && !p.plan.skipped).map((p) => p.itemKey)).size,
    skipped: plans.filter((p) => p.plan.skipped).length,
    stockLines: plans.filter((p) => p.stock).length,
    packsSet: plans.filter((p) => p.packUpdate).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }

  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const done = await runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'ItemImport',
    entityId: done.reference,
    after: { fileName, created: done.created, variants: done.variants, stockLines: done.stockLines, packsSet: done.packsSet },
  })
  const items = done.created.length - done.variants
  res.status(201).json({
    success: true,
    message: `Imported ${items} new ${items === 1 ? 'item' : 'items'}${
      done.variants ? `, ${done.variants} new ${done.variants === 1 ? 'variant' : 'variants'} (colours and sizes)` : ''
    }${done.stockLines ? ` and ${done.stockLines} ${done.stockLines === 1 ? 'line' : 'lines'} of opening stock` : ''}${
      done.packsSet ? `. How ${done.packsSet} ${done.packsSet === 1 ? 'item comes' : 'items come'} packed is set` : ''
    }.`,
    data: { summary, created: done.created, variants: done.variants, stockLines: done.stockLines, packsSet: done.packsSet },
  })
})

/*
 * The tabs of Items & Products: how many items each holds, and its categories
 * in the order the floor uses them, each with its process and sub-categories,
 * counted. Ahead of the CRUD, whose GET /:id would take "groups" for an id.
 */
router.get('/items/groups', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = await itemGroupTree({ activeOnly: req.query.active === 'true', parentsOnly: req.query.variants === 'false' })
  res.json({ success: true, data })
})

// ─────────────────────────────────────────────────────────────
// The Parameter Master and item variants (30 Nov 2026, lib/variants)
// ─────────────────────────────────────────────────────────────

const parameterBody = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(40),
  code: z.string().trim().min(1, 'Give it a code').max(20).regex(/^[A-Za-z0-9]+$/, 'Letters and numbers only'),
})
const valueBody = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(50),
  // Goes into each variant's code (BUT-005/BK-24L): short, no spaces or slashes. Left empty
  // (the owner, 1 Dec 2026: "keep short code optional"), one is made from the name (nextValueCode).
  code: z.preprocess(
    (v) => (typeof v === 'string' && !v.trim() ? undefined : v ?? undefined),
    z.string().trim().max(12, 'At most 12 letters').regex(/^[A-Za-z0-9.]+$/, 'Letters, numbers and a dot only').optional(),
  ),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
})

/** Every parameter and its values, with how many items carry each: the Parameter Master's page. */
router.get('/parameters', requirePermission(MODULE, 'view'), async (_req, res) => {
  await ensureStandardParameters()
  const parameters = await prisma.parameter.findMany({
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      values: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { items: true } } } },
      categories: { select: { category: { select: { id: true, name: true } } } },
    },
  })
  res.json({
    success: true,
    data: parameters.map((p) => ({
      id: p.id,
      name: p.name,
      code: p.code,
      isActive: p.isActive,
      categories: p.categories.map((c) => c.category),
      values: p.values.map((v) => ({ id: v.id, name: v.name, code: v.code, sortOrder: v.sortOrder, isActive: v.isActive, items: v._count.items })),
    })),
  })
})

router.post('/parameters', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = parameterBody.parse(req.body ?? {})
  const code = body.code.toUpperCase()
  const clash = await prisma.parameter.findFirst({ where: { OR: [{ name: { equals: body.name, mode: 'insensitive' } }, { code }] } })
  if (clash) throw new AppError(`There is a parameter called ${clash.name} (${clash.code}) already.`, 409, 'DUPLICATE')
  // After the ones already there (Colour, Size…), never ahead of them.
  const last = await prisma.parameter.aggregate({ _max: { sortOrder: true } })
  const made = await prisma.parameter.create({ data: { name: body.name, code, sortOrder: (last._max.sortOrder ?? 0) + 1 } })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'Parameter', entityId: made.id, after: made })
  res.status(201).json({ success: true, message: `${made.name} added.`, data: made })
})

router.patch('/parameters/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = z.object({ name: z.string().trim().min(1).max(40).optional(), isActive: z.boolean().optional() }).parse(req.body ?? {})
  const before = await prisma.parameter.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('That parameter does not exist.', 404, 'NOT_FOUND')
  if (body.name) {
    const clash = await prisma.parameter.findFirst({ where: { name: { equals: body.name, mode: 'insensitive' }, NOT: { id: before.id } } })
    if (clash) throw new AppError(`There is a parameter called ${clash.name} already.`, 409, 'DUPLICATE')
  }
  const after = await prisma.parameter.update({ where: { id: before.id }, data: body })
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'Parameter', entityId: after.id, before, after })
  res.json({ success: true, message: `${after.name} saved.`, data: after })
})

router.post('/parameters/:id/values', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = valueBody.parse(req.body ?? {})
  const parameter = await prisma.parameter.findUnique({ where: { id: req.params.id }, include: { _count: { select: { values: true } } } })
  if (!parameter) throw new AppError('That parameter does not exist.', 404, 'NOT_FOUND')
  const code = body.code ? body.code.toUpperCase() : await nextValueCode(prisma, parameter.id, body.name)
  const clash = await prisma.parameterValue.findFirst({
    where: { parameterId: parameter.id, OR: [{ name: { equals: body.name, mode: 'insensitive' } }, { code: { equals: code, mode: 'insensitive' } }] },
  })
  if (clash) throw new AppError(`${parameter.name} has ${clash.name} (${clash.code}) already.`, 409, 'DUPLICATE')
  const made = await prisma.parameterValue.create({
    data: { parameterId: parameter.id, name: body.name, code, sortOrder: body.sortOrder ?? (parameter._count.values + 1) * 10 },
  })
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'ParameterValue', entityId: made.id, after: made })
  res.status(201).json({ success: true, message: `${made.name} (${made.code}) added to ${parameter.name}.`, data: made })
})

/*
 * The values of each parameter as a master list (1 Dec 2026), for the
 * Parameters page: searched, sorted and paged like every other master, added
 * and edited in the standard form, switched off rather than deleted while
 * variants carry them.
 *
 * A new name shows on the variants made with it; a new code is for variants
 * made from now on — the codes already given out stay, as a code is quoted on
 * papers that are already printed. A value never used can be deleted; one
 * that variants carry stays, switched off, so their history keeps it.
 */
const valueClash = (parameterId: string, field: 'name' | 'code', value: string, exceptId?: string) =>
  parameterValueClash(prisma, parameterId, field, value, exceptId)

/*
 * How much each value of a parameter is used (26 Dec 2026, the owner: colour picking made quicker): the items
 * that carry it, and for colours the styles that list it too. The pickers put the most used at the top. Read only.
 */
router.get('/parameter-values/usage', readStyleForm, async (req, res) => {
  const parameterId = typeof req.query.parameterId === 'string' ? req.query.parameterId : ''
  if (!parameterId) throw new AppError('Say which parameter.', 400, 'NO_PARAMETER')
  const byItems = await prisma.itemParameterValue.groupBy({ by: ['valueId'], where: { parameterId }, _count: { _all: true } })
  const used: Record<string, number> = Object.fromEntries(byItems.map((r) => [r.valueId, r._count._all]))
  const colours = await colourMaster()
  if (colours.parameterId === parameterId) {
    const flat = (s: string) => s.toLowerCase().replace(/\s+/g, '')
    const idOf = new Map(colours.values.map((v) => [flat(v.name), v.id]))
    for (const s of await prisma.style.findMany({ select: { colors: true } })) {
      for (const c of new Set(s.colors.map(flat))) {
        const id = idOf.get(c)
        if (id) used[id] = (used[id] ?? 0) + 1
      }
    }
  }
  res.json({ success: true, data: used })
})

router.use(
  '/parameter-values',
  crudRouter({
    model: 'parameterValue',
    module: MODULE,
    entityType: 'ParameterValue',
    createSchema: valueBody.extend({ parameterId: z.string().min(1, 'Pick the parameter'), isActive: z.boolean().optional() }),
    updateSchema: valueBody.partial().extend({ parameterId: z.string().optional(), isActive: z.boolean().optional() }),
    searchFields: ['name', 'code'],
    sortableFields: ['sortOrder', 'name', 'code', 'createdAt'],
    defaultSort: { field: 'sortOrder', order: 'asc' },
    filters: { parameterId: { where: (v) => ({ parameterId: { in: v } }) } },
    include: { _count: { select: { items: true } } },
    // A value variants carry is never deleted: switched off, they keep it.
    permanentDelete: { items: { one: 'variant', many: 'variants', then: 'refuse' } },
    beforeSave: async (data, before) => {
      const parameterId = String(before?.parameterId ?? data.parameterId ?? '')
      if (before && data.parameterId && data.parameterId !== before.parameterId) {
        throw new ZodError([{ code: 'custom', path: ['parameterId'], message: 'A value stays with its parameter. Add it to the other one as a new value instead.' }])
      }
      const parameter = await prisma.parameter.findUnique({ where: { id: parameterId }, include: { _count: { select: { values: true } } } })
      if (!parameter) throw new ZodError([{ code: 'custom', path: ['parameterId'], message: 'Pick the parameter' }])
      const out: Record<string, unknown> = { ...data }
      delete out.parameterId
      if (typeof out.code === 'string') out.code = out.code.toUpperCase()
      if (typeof out.name === 'string' && (!before || out.name.toLowerCase() !== String(before.name).toLowerCase())) await valueClash(parameterId, 'name', out.name, before?.id as string | undefined)
      // A new value with no code typed: one made from its name, never one its parameter already has.
      if (!before && !out.code) out.code = await nextValueCode(prisma, parameterId, String(out.name ?? ''))
      if (typeof out.code === 'string' && (!before || out.code !== String(before.code).toUpperCase())) await valueClash(parameterId, 'code', out.code, before?.id as string | undefined)
      if (!before) {
        out.parameterId = parameterId
        if (out.sortOrder === undefined) out.sortOrder = (parameter._count.values + 1) * 10
      }
      return { data: out }
    },
    afterSave: async (saved, _input, before) => {
      if (before && saved.name !== before.name) await followValueName(prisma, saved.id)
    },
  }),
)

/** The parameters a category's items come in: its own, and what it takes from its main category. */
router.get('/item-categories/:id/parameters', requirePermission(MODULE, 'view'), async (req, res) => {
  const cat = await prisma.itemCategory.findUnique({
    where: { id: req.params.id },
    select: { id: true, name: true, parentId: true, parameters: { orderBy: { sortOrder: 'asc' }, select: { parameterId: true } } },
  })
  if (!cat) throw new AppError('That category does not exist.', 404, 'NOT_FOUND')
  // Its name, for the item form's "Use colours for Fabric".
  res.json({ success: true, data: { name: cat.name, own: cat.parameters.map((p) => p.parameterId), effective: await parametersOfCategory(prisma, cat.id) } })
})

/**
 * Sets the parameters a category's items come in, in the order given. A
 * parameter its items' variants already vary by stays: removing it would
 * leave them with a colour or size nobody can pick again.
 */
router.patch('/item-categories/:id/parameters', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = z.object({ parameterIds: z.array(z.string().min(1)).max(10) }).parse(req.body ?? {})
  const cat = await prisma.itemCategory.findUnique({ where: { id: req.params.id }, include: { parameters: true } })
  if (!cat) throw new AppError('That category does not exist.', 404, 'NOT_FOUND')
  const ids = [...new Set(body.parameterIds)]
  // Bought materials only: a finished good's colours and sizes come from its style, and a
  // fixed asset or semi-finished piece is never bought by colour and size.
  if (ids.length && (await groupOfCategory(cat.id))?.group !== 'RAW_MATERIALS') {
    throw new AppError('Colours and sizes are set on Raw Materials categories only.', 400, 'PARAMETERS_RAW_ONLY')
  }
  const known = await prisma.parameter.count({ where: { id: { in: ids } } })
  if (known !== ids.length) throw new AppError('One of those parameters no longer exists.', 400, 'BAD_PARAMETER')
  const dropped = cat.parameters.map((p) => p.parameterId).filter((id) => !ids.includes(id))
  if (dropped.length) {
    // Its own items, and a main category's subcategories that take its colours and sizes,
    // having none of their own; one with its own keeps them whatever its main has.
    const inUse = await prisma.itemParameterValue.findFirst({
      where: { parameterId: { in: dropped }, item: { OR: [{ categoryId: cat.id }, { category: { parentId: cat.id, parameters: { none: {} } } }] } },
      select: { parameter: { select: { name: true } } },
    })
    if (inUse) throw new AppError(`Items in ${cat.name} already have variants by ${inUse.parameter.name.toLowerCase()}, so it stays.`, 409, 'PARAMETER_IN_USE')
  }
  await prisma.$transaction([
    prisma.itemCategoryParameter.deleteMany({ where: { categoryId: cat.id } }),
    prisma.itemCategoryParameter.createMany({ data: ids.map((parameterId, i) => ({ categoryId: cat.id, parameterId, sortOrder: i })) }),
  ])
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'ItemCategory', entityId: cat.id, before: { parameters: cat.parameters.map((p) => p.parameterId) }, after: { parameters: ids } })
  res.json({ success: true, message: `${cat.name}: parameters saved.`, data: { own: ids, effective: await parametersOfCategory(prisma, cat.id) } })
})

/** A parent's Variants window: the values it may take, and the variants it has, with their stock. */
router.get('/items/:id/variants', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await variantsOf(prisma, req.params.id) })
})

/*
 * Whether an item could take colours as their parent, and if not why (21 Dec
 * 2026): its Edit form asks, so an item with stock of its own is offered to
 * stay as one of its colours instead (lib/itemMaster adoptAsColour).
 */
router.get('/items/:id/parent-check', requirePermission(MODULE, 'view'), async (req, res) => {
  const item = await prisma.item.findUnique({ where: { id: req.params.id }, select: { id: true, code: true } })
  if (!item) throw new AppError('That item does not exist.', 404, 'NOT_FOUND')
  res.json({ success: true, data: await canBecomeParent(prisma, item) })
})

/**
 * Makes a parent's variants: one per combination of the values ticked
 * (`values`), and/or exactly the colour × size cells ticked on its matrix
 * (`combinations`, 2 Dec 2026); any it already has left alone, none removed.
 */
router.post('/items/:id/variants', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = z
    .object({
      values: z.record(z.array(z.string().min(1)).max(200)).optional(),
      combinations: z.array(z.record(z.string().min(1))).max(2000).optional(),
      // Its variants unticked or ticked again on the matrix: switched off or on with the new ones, never removed.
      switchOff: z.array(z.string().min(1)).max(2000).optional(),
      switchOn: z.array(z.string().min(1)).max(2000).optional(),
      // A colour or size given to the variants it has (made by size only, now in colours too): { parameterId: valueId }.
      extend: z.record(z.string().min(1)).optional(),
    })
    .parse(req.body ?? {})
  const out = await changeVariants(req.params.id, {
    extend: body.extend ?? {},
    ticked: body.values ?? {},
    combinations: body.combinations ?? [],
    switch: { off: body.switchOff ?? [], on: body.switchOn ?? [] },
  })
  for (const v of out.made) await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'Item', entityId: v.id, after: { ...v, parentItemId: out.parent.id } })
  await auditSwitched(req, out)
  await auditExtended(req, out)
  const said = [
    out.extended.length ? `${out.extended.length} ${out.extended.length === 1 ? 'variant' : 'variants'} given ${out.extended[0].given}` : null,
    out.made.length ? `${out.made.length} ${out.made.length === 1 ? 'variant' : 'variants'} made` : null,
    out.already.length ? `${out.already.length} already there` : null,
    out.switchedOff.length ? `${out.switchedOff.length} switched off` : null,
    out.switchedOn.length ? `${out.switchedOn.length} switched on` : null,
  ].filter(Boolean)
  res.status(out.made.length ? 201 : 200).json({ success: true, message: `${out.parent.code}: ${said.join(', ')}.`, data: { ...out, ...(await variantsOf(prisma, out.parent.id)) } })
})

/**
 * Deletes one of a parent's variants for good (2 Dec 2026): Admin or Super
 * Admin only, and only one never used anywhere (lib/variants deleteVariant);
 * a used one is refused and can be switched off instead.
 */
router.delete('/items/:id/variants/:variantId', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  if (!req.user?.superAdmin && !isAdmin(req.user)) {
    throw new AppError('Only an Admin or Super Admin can delete a variant. Switch it off instead.', 403, 'ADMIN_ONLY')
  }
  const gone = await deleteVariant(req.params.id, req.params.variantId)
  await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'Item', entityId: gone.id, before: gone, after: { deleted: true } })
  res.json({ success: true, message: `${gone.code} deleted.`, data: await variantsOf(prisma, req.params.id) })
})

router.use(
  '/items',
  crudRouter({
    model: 'item',
    module: MODULE,
    entityType: 'Item',
    createSchema: createItemSchema,
    updateSchema: updateItemSchema,
    // No two with the same name (ignoring capitals and spaces) — a fabric's
    // name once for each design and colour it comes in (lib/fabric).
    uniqueFields: ITEM_UNIQUE_FIELDS,
    uniqueScope: itemUniqueScope,
    // Typing "linen" finds linen items by their category as well as their
    // name; "cutting" finds what the cutting floor uses. "1164" or "Navy"
    // finds a fabric by its design and colour, which several same-name
    // fabric items differ by.
    searchFields: [
      'name',
      'code',
      'description',
      'hsnCode',
      'designNo',
      'color',
      'size',
      'category.name',
      'category.parent.name',
      'department.name',
      'uom.name',
    ],
    sortableFields: ['name', 'code', 'createdAt', 'standardRate'],
    filters: {
      type: {
        // Only real item types reach Prisma; anything else would be a 500.
        where: (v) => ({ type: { in: v.filter((t) => ITEM_TYPES.has(t)) } }),
        facets: ['type'],
      },
      // A main category takes in everything filed under its sub-categories.
      categoryId: {
        where: (v) => ({ OR: [{ categoryId: { in: v } }, { category: { parentId: { in: v } } }] }),
        facets: ['categoryId'],
      },
      subCategoryId: { where: (v) => ({ categoryId: { in: v } }), facets: ['categoryId'] },
      departmentId: { where: noneOr('departmentId'), facets: ['departmentId'] },
      uomId: { where: (v) => ({ uomId: { in: v } }), facets: ['uomId'] },
      // The tab of Items & Products: by the category the item is filed under.
      group: {
        where: (v) => ({ category: { itemGroup: { in: v.filter((g) => ITEM_GROUPS.has(g)) as ItemGroup[] } } }),
      },
      /*
       * Variants (30 Nov 2026, lib/variants). `stockable=true`: what stock can
       * be booked to — every item but a parent with variants, whose stock is
       * its variants'. `parentItemId`: one parent's variants. `variants=false`:
       * parents and plain items only, the variants folded under them.
       */
      stockable: { where: (v) => (v.includes('true') ? { variants: { none: {} } } : {}) },
      parentItemId: { where: (v) => ({ parentItemId: { in: v } }) },
      variants: { where: (v) => (v.includes('false') ? { parentItemId: null } : {}) },
    },
    facets: ['type', 'categoryId', 'departmentId', 'uomId'],
    defaultSort: { field: 'name', order: 'asc' },
    include: itemInclude,
    // Each item goes out with the GST rate its HSN code carries in the HSN
    // master, in `taxRate` where every order and bill form already looks.
    afterRead: (rows) => withHsnRates(prisma, rows),
    // A finished good is one style in one colour, and the colour must be one
    // of that style's own; the department comes from the category, and the
    // item has to fit its category (lib/itemMaster).
    beforeSave: itemBeforeSave,
    // A parent renamed passes its name to its variants.
    afterSave: itemAfterSave,
    // A new item and the colours ticked on its form: both saved, or neither, and never twice (lib/itemMaster).
    create: async ({ data, input, assertUnique }) => {
      // A finished good with its style's colours ticked (8 Dec 2026): the item and a variant per colour, together.
      const colours = coloursOf(input.variantColours)
      const variants = colours.length
        ? { values: await fgColourValues(String(data.styleId), colours) }
        : { values: input.variantValues, combinations: input.variantCombinations }
      const out = await saveNewItem(data, variants, assertUnique)
      return { created: out.item, alsoMade: out.variants.map((v) => ({ id: v.id, after: v })) }
    },
    // With only parents listed (`variants=false`), a parent is found by its variants' codes, colours and sizes.
    searchAlso: (q, query) =>
      query.variants === 'false'
        ? [{ variants: { some: { OR: ['code', 'color', 'size'].map((f) => ({ [f]: { contains: q, mode: 'insensitive' } })) } } }]
        : [],
    // The list as a sheet: a variant with its parent's code, colour and size (itemImport).
    exportSheet: {
      fileName: 'items',
      build: (rows) => itemWorkbook(rows),
    },
  }),
)

/*
 * Styles from a spreadsheet, as items and categories: check first, then all
 * or nothing. New styles only; one already there is skipped. Ahead of the
 * CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/styles/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await styleImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'styles-with-current-list.xlsx' : 'styles-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/styles/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await styleImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await styleImport.planImport(rows)
  const summary = {
    rows: plans.length,
    newStyles: plans.filter((p) => p.create).length,
    existing: plans.filter((p) => p.plan.style === 'existing').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const created = await styleImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'StyleImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} new ${created.length === 1 ? 'style' : 'styles'}.`
      : 'Nothing to import: every style is already in the system.',
    data: { summary, created },
  })
})

/*
 * What a style's BOMs stand on, checked before the style is saved.
 *
 * A BOM gives quantities per size of the style's size run, and is made for one
 * of the style's colours. Changing the size run left every such BOM pointing at
 * sizes the style no longer has, and the next save of any of them failed with
 * "Size 40 is not in the size run"; taking a colour off left its BOM for a
 * colour that no longer existed. Both are refused while a live BOM relies on
 * them. Ahead of the CRUD router, so the shared CRUD code is left alone.
 */
router.patch('/styles/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, _res, next) => {
  const style = await prisma.style.findUnique({
    where: { id: req.params.id },
    select: { code: true, sizeGroupId: true, colors: true, stage: true, brandId: true, brandType: true, isActive: true },
  })
  if (!style) return next()
  const body = (req.body ?? {}) as {
    sizeGroupId?: string | null
    colors?: unknown
    brandId?: string | null
    brandType?: unknown
    isActive?: unknown
  }
  const live = { styleId: req.params.id, status: { not: 'OBSOLETE' as const } }

  // A style still in sampling is changed from its sample request, where the
  // request's lock, its rules on what a released round was made in, and its
  // history all apply. Here only what sampling does not rely on: fabric, fit,
  // GSM and the like. The full form sends every field, so only a change counts.
  if (style.stage === 'DEVELOPMENT') {
    const sameColours = (list: unknown) =>
      Array.isArray(list) &&
      JSON.stringify(list.map((c) => String(c).trim()).sort()) === JSON.stringify([...style.colors].sort())
    const reshaped =
      (body.brandId !== undefined && (body.brandId || null) !== style.brandId) ||
      (body.brandType !== undefined && body.brandId === undefined && body.brandType !== style.brandType) ||
      (body.sizeGroupId !== undefined && (body.sizeGroupId || null) !== style.sizeGroupId) ||
      (body.colors !== undefined && !sameColours(body.colors))
    if (reshaped) {
      throw new AppError(
        `${style.code} is still in sampling. Change its brand, size run or colours from its sample request.`,
        409,
        'STYLE_IN_SAMPLING',
      )
    }
    if (body.isActive === false && style.isActive) await assertNotSampling(req.params.id, style.code)
  }

  if (body.sizeGroupId !== undefined && (body.sizeGroupId || null) !== style.sizeGroupId) {
    const sized = await prisma.bOM.count({
      where: {
        ...live,
        OR: [{ baseSizeId: { not: null } }, { lines: { some: { sizes: { some: {} } } } }],
      },
    })
    if (sized > 0) {
      throw new AppError(
        `${sized} ${sized === 1 ? 'BOM' : 'BOMs'} for ${style.code} ${sized === 1 ? 'gives' : 'give'} quantities by size in the current size run. Changing the run would leave them pointing at sizes the style no longer has. Clear their per-size quantities first, or make a new style for the new run.`,
        409,
        'STYLE_SIZE_RUN_IN_USE',
      )
    }
  }

  if (Array.isArray(body.colors)) {
    const kept = new Set(body.colors.map((c) => String(c).trim().toLowerCase()))
    const removed = style.colors.filter((c) => !kept.has(c.trim().toLowerCase()))
    if (removed.length > 0) {
      const boms = await prisma.bOM.findMany({
        where: { ...live, ...bomForAnyColour(removed) },
        select: { color: true, colors: true, version: true },
      })
      if (boms.length > 0) {
        const gone = new Set(removed.map((c) => c.trim().toLowerCase()))
        const named = [...new Set(boms.flatMap((b) => bomColoursOf(b)).filter((c) => gone.has(c.trim().toLowerCase())))].join(', ')
        throw new AppError(
          `${style.code} has a BOM for ${named}. Make that BOM obsolete before taking the colour off the style.`,
          409,
          'STYLE_COLOUR_IN_USE',
        )
      }
      // A finished good is one style in one colour (2 Dec 2026): its item, stock and orders go by the colour.
      const items = await prisma.item.findMany({
        where: { styleId: req.params.id, OR: removed.map((c) => ({ color: { equals: c, mode: 'insensitive' as const } })) },
        select: { code: true, color: true },
        orderBy: { code: 'asc' },
      })
      if (items.length > 0) {
        const named = items.map((i) => `${i.color} (${i.code})`).join(', ')
        throw new AppError(
          `${style.code} already has a finished-goods item in ${named}. Its item and stock depend on the colour, so it stays on the style.`,
          409,
          'STYLE_COLOUR_HAS_ITEM',
        )
      }
    }
  }
  next()
})

/*
 * Switching off a style an open sample request is developing would leave the
 * request sampling a style it can no longer release. That request is
 * cancelled instead; once none is open, the style can be switched off here.
 */
async function assertNotSampling(styleId: string, code: string) {
  const open = await prisma.sampleRequest.findFirst({
    where: { styleId, cancelledAt: null },
    select: { number: true },
  })
  if (open) {
    throw new AppError(
      `${code} is still in sampling on ${open.number}. Cancel that request rather than switching the style off.`,
      409,
      'STYLE_IN_SAMPLING',
    )
  }
}
router.delete('/styles/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, _res, next) => {
  const style = await prisma.style.findUnique({ where: { id: req.params.id }, select: { code: true, stage: true } })
  if (style?.stage === 'DEVELOPMENT') await assertNotSampling(req.params.id, style.code)
  next()
})

/**
 * The colours a style can be given: the Parameter Master's Colour list
 * (2 Dec 2026), switched-on values in the master's order. Under Styles, so
 * the style form reads it with Styles access alone.
 */
router.get('/styles/colours', readStyleForm, async (req, res) => {
  const { parameterId, values } = await colourMaster()
  // With a style: the colours its finished-goods items are in, which stay on it.
  const styleId = typeof req.query.styleId === 'string' ? req.query.styleId : ''
  const items = styleId
    ? await prisma.item.findMany({ where: { styleId, color: { not: null } }, select: { id: true, code: true, color: true, parentItemId: true, isActive: true }, orderBy: { code: 'asc' } })
    : []
  res.json({
    success: true,
    data: {
      parameterId,
      values: values.filter((v) => v.isActive),
      // Switched off: a style colour spelt so is "in the master, switched off", not unknown.
      switchedOff: values.filter((v) => !v.isActive).map((v) => v.name),
      // Each with its id and its item's (a colour variant's parent), for "Use …" on New Item (8 Dec 2026).
      // Switched off too (16 Dec 2026): it still holds its colour, so the form says so.
      items: items.map((i) => ({ id: i.id, code: i.code, color: i.color as string, parentItemId: i.parentItemId, isActive: i.isActive })),
    },
  })
})

/**
 * Style colours not spelt as the Colours master spells them, with the styles
 * using each and the master value it differs from only by case or spaces.
 * A preview: nothing is changed.
 */
router.get('/styles/colour-check', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await colourCheck() })
})

/**
 * "Use Black": one style colour renamed to the master's spelling, on every
 * style that has it, with their finished-goods items and BOMs, together.
 * Only when pressed, and only for a case-or-spaces difference.
 */
router.post('/styles/colour-check/use', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const body = z.object({ colour: z.string().min(1).max(50), valueId: z.string().min(1) }).parse(req.body ?? {})
  const done = await useMasterSpelling(body.colour, body.valueId)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'StyleColour', entityId: `COLOUR-${body.valueId}`, before: { colour: body.colour }, after: done })
  const also = [done.items ? `${done.items} finished-goods ${done.items === 1 ? 'item' : 'items'}` : '', done.boms ? `${done.boms} ${done.boms === 1 ? 'BOM' : 'BOMs'}` : ''].filter(Boolean)
  res.json({
    success: true,
    message: `"${done.colour}" is now "${done.to}" on ${done.styles.join(', ')}${also.length ? `, with ${also.join(' and ')}` : ''}.`,
    data: done,
  })
})

/**
 * The code a new style would get, shown on the form while it is filled in:
 * brand, garment type and season decide it. The code given on save is worked
 * out again then, so two people adding a shirt at once still get two codes.
 */
/**
 * The fabric items a style can be made of (Raw Materials → Fabric: plain
 * fabrics and parents, never a colour variant), and where "+ New fabric"
 * files a new one. `keep`: the style's own fabric, even if switched off since.
 */
router.get('/styles/fabric-items', readStyleForm, async (req, res) => {
  const keep = typeof req.query.keep === 'string' && req.query.keep ? req.query.keep : undefined
  res.json({ success: true, data: await styleFabricItems(keep) })
})

/**
 * The fabric line a new BOM for this style and colour starts with: the
 * style's fabric item, or its variant in the BOM's colour. A suggestion only:
 * the BOM form fills it in, and the person can change it.
 */
router.get('/styles/:id/fabric-for-bom', requirePermission(MODULE, 'view'), async (req, res) => {
  const colour = typeof req.query.colour === 'string' ? req.query.colour : ''
  res.json({ success: true, data: await bomFabricSuggestion(req.params.id, colour) })
})

router.get('/styles/next-code', requirePermission(MODULE, 'create'), async (req, res) => {
  const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '')
  res.json({
    success: true,
    data: { code: await peekStyleCode({ brandId: q('brandId'), brandType: q('brandType'), category: q('category'), season: q('season') }) },
  })
})

/**
 * The garment types in use, one per type however it was spelled, with the
 * routing a style of that type follows. Shaped as a master list, so the Style
 * form suggests from it.
 */
router.get('/garment-types', requirePermission(MODULE, 'view'), async (_req, res) => {
  const data = await garmentTypes(prisma)
  res.json({ success: true, data, pagination: { page: 1, limit: data.length, total: data.length, pages: 1 } })
})

const routingChoice = {
  id: true,
  code: true,
  name: true,
  styleId: true,
  category: true,
  isActive: true,
  version: true,
  updatedAt: true,
  steps: { orderBy: { sequence: 'asc' as const }, select: { operation: { select: { name: true } } } },
} satisfies Prisma.RoutingSelect
const choiceOf = (r: Prisma.RoutingGetPayload<{ select: typeof routingChoice }>) => ({
  id: r.id,
  code: r.code,
  name: r.name,
  category: r.category,
  isActive: r.isActive,
  version: r.version,
  updatedAt: r.updatedAt,
  steps: r.steps.map((s) => s.operation.name),
})

/**
 * The routings the Style form shows: the style's own, and every shared one
 * (for a garment type, or any style) it could follow. Which one it follows
 * is worked out on the form as the garment type is typed — own, then the one
 * chosen, then its garment type's, then any style's (trackedRoutings).
 */
router.get('/styles/routing-choices', readStyleForm, async (req, res) => {
  const styleId = typeof req.query.styleId === 'string' ? req.query.styleId : ''
  const [own, shared] = await Promise.all([
    styleId ? prisma.routing.findMany({ where: { styleId, isActive: true }, select: routingChoice, orderBy: { updatedAt: 'desc' } }) : Promise.resolve([]),
    prisma.routing.findMany({ where: { styleId: null }, select: routingChoice, orderBy: [{ category: 'asc' }, { updatedAt: 'desc' }] }),
  ])
  res.json({ success: true, data: { own: own.map(choiceOf), shared: shared.map(choiceOf) } })
})

/** A style's colours, each with what its BOM gives it, its item and barcodes: the table opened under it on the list. */
router.get('/styles/:id/colours', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  res.json({ success: true, data: await styleColourRows(prisma, req.params.id, maySeeCosts(req.user)) })
})

// How a style is saved lives in lib/styleSave, which a sample's style uses too (14 Dec 2026).

router.use(
  '/styles',
  crudRouter({
    model: 'style',
    module: MODULE,
    entityType: 'Style',
    createSchema: createStyleSchema.extend({ newRouting: newStyleRoutingSchema.optional() }),
    updateSchema: updateStyleSchema,
    searchFields: ['name', 'code', 'season', 'category', 'fabricType'],
    sortableFields: ['name', 'code', 'createdAt', 'season'],
    defaultSort: { field: 'code', order: 'asc' },
    include: styleInclude,
    // The Styles list's figures (sizes, BOM, routing, MRP; cost and price for those who may see costs), worked out
    // only when the list asks (`summary=true`): the style pickers on orders and BOMs read this list too, and need none.
    afterRead: async (rows, req) => (req.query.summary === 'true' ? withStyleSummary(prisma, rows, maySeeCosts(req.user)) : rows),
    // A new style, its code and (when made on its form) its routing, in one
    // transaction: the code is taken from its run's counter there (LDCM-SH-2701,
    // 12 Dec 2026), so a save that fails gives the number back. A code given
    // (an import of existing styles) is kept.
    create: async ({ data, req }) => {
      const { newRouting, ...style } = data as Record<string, unknown> & { newRouting?: NewStyleRouting }
      const made = await prisma.$transaction((tx) => createStyleRecord(tx, style, newRouting, req.user!.id), ROUTING_TX)
      if (made.routing)
        await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'Routing', entityId: made.routing.id, after: made.routing })
      return { created: made.created }
    },
    // The brand picked decides the kind (LD Cotton Mills, VHAGAR, Custom),
    // which labels, prices and reports go by. A style must have one or the other.
    // Colours, lists, fabric, routing and brand as every style is saved (lib/styleSave).
    beforeSave: async (input, before) => ({ data: await prepareStyleInput(input, before ?? null) }),
    filters: {
      brandType: { where: (v) => ({ brandType: { in: v } }), facets: ['brandType'] },
      // By the brand itself: Stich Code's styles apart from LD Cotton Mills'.
      brandId: { where: (v) => ({ brandId: { in: v } }), facets: ['brandId'] },
      // DEVELOPMENT (still in sampling) or PRODUCTION. Left out lists both, as
      // the Styles master does; order, BOM and production pickers ask for
      // PRODUCTION. A value that is neither matches nothing.
      stage: {
        where: (v) => ({ stage: { in: v.filter((x) => x === 'DEVELOPMENT' || x === 'PRODUCTION') } }),
        facets: ['stage'],
      },
      category: textFilter('category'),
      season: textFilter('season'),
      fabricType: textFilter('fabricType'),
      fit: textFilter('fit'),
      sizeGroupId: {
        where: (v) => {
          const ids = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (ids.length) or.push({ sizeGroupId: { in: ids } })
          if (v.includes('none')) or.push({ sizeGroupId: null })
          return { OR: or }
        },
        facets: ['sizeGroupId'],
      },
      // Styles made in any of the colours picked.
      colour: {
        where: (v) => {
          const colours = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (colours.length) or.push({ colors: { hasSome: colours } })
          if (v.includes('none')) or.push({ colors: { isEmpty: true } })
          return { OR: or }
        },
        facets: ['colour'],
      },
    },
    facets: ['brandType', 'brandId', 'stage', 'category', 'season', 'fabricType', 'fit', 'sizeGroupId', 'colour'],
    // Colours are a list on each style, so they are counted one by one: a
    // style in White and Navy counts once under each.
    customFacets: {
      colour: async (where) => {
        const rows = await prisma.style.findMany({ where, select: { colors: true } })
        const counts: Record<string, number> = {}
        for (const r of rows) {
          for (const c of new Set(r.colors.map((x) => x.trim()).filter(Boolean))) counts[c] = (counts[c] ?? 0) + 1
          if (r.colors.length === 0) counts.none = (counts.none ?? 0) + 1
        }
        return counts
      },
    },
  }),
)

/**
 * Contractors: who does a process on the floor — a cutting master, a
 * stitching contractor and their team. Picked on a routing step, beside its
 * line. Kept, never deleted, once a routing names them: switched off instead.
 */
router.use(
  '/contractors',
  crudRouter({
    model: 'contractor',
    module: MODULE,
    entityType: 'Contractor',
    createSchema: createContractorSchema,
    updateSchema: updateContractorSchema,
    searchFields: ['name', 'code', 'phone'],
    sortableFields: ['name', 'code', 'createdAt'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { _count: { select: { routingSteps: true } } },
    filters: {
      operationIds: { where: (v) => ({ operationIds: { hasSome: v } }), facets: ['operationIds'] },
    },
    facets: ['operationIds'],
    // A contractor counts under each process they take on.
    customFacets: {
      operationIds: async (where) => {
        const rows = await prisma.contractor.findMany({ where, select: { operationIds: true } })
        const counts: Record<string, number> = {}
        for (const r of rows) for (const id of new Set(r.operationIds)) counts[id] = (counts[id] ?? 0) + 1
        return counts
      },
    },
    // Each process named, so the list can say "Cutting, Stitching".
    afterRead: async (rows) => {
      const ids = [...new Set(rows.flatMap((r) => (r.operationIds as string[] | undefined) ?? []))]
      const ops = ids.length ? await prisma.operation.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sortOrder: true } }) : []
      const byId = new Map(ops.map((o) => [o.id, o]))
      return rows.map((r) => ({
        ...r,
        processes: ((r.operationIds as string[] | undefined) ?? [])
          .map((id) => byId.get(id))
          .filter(Boolean)
          .sort((a, b) => a!.sortOrder - b!.sortOrder)
          .map((o) => ({ id: o!.id, name: o!.name })),
      }))
    },
    // One name, one person: "Ramesh" and "ramesh " are the same contractor on every pick list.
    uniqueFields: ['name'],
    // Every process named must be one in the Routing Masters.
    beforeSave: async (raw, before) => {
      const data = typeof raw.name === 'string' ? { ...raw, name: raw.name.trim().replace(/\s+/g, ' ') } : raw
      // Also against names saved with stray spaces before they were tidied ("Ramesh ").
      if (typeof data.name === 'string') {
        const key = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
        const others = await prisma.contractor.findMany({ where: before?.id ? { NOT: { id: before.id as string } } : {}, select: { name: true, code: true, isActive: true } })
        const clash = others.find((c) => key(c.name) === key(data.name as string))
        if (clash && !(before && key(String(before.name ?? '')) === key(data.name))) {
          const inactive = clash.isActive === false ? ', inactive — edit it to bring it back' : ''
          throw new ZodError([{ code: 'custom', path: ['name'], message: `${clash.name.trim()} (${clash.code}) already exists${inactive}. If it is a different one, add something to tell them apart, such as the town.` }])
        }
      }
      const ids = data.operationIds as string[] | undefined
      if (ids?.length) {
        const unique = [...new Set(ids)]
        const found = await prisma.operation.count({ where: { id: { in: unique } } })
        if (found !== unique.length) throw new AppError('One of those processes is not in the Routing Masters.', 400, 'BAD_PROCESS')
        return { data: { ...data, operationIds: unique } }
      }
      return { data }
    },
  }),
)

// No `injectOnCreate`: a bank account belongs to the business, not to one
// of its stores, and the model carries no companyId to fill in.
router.use(
  '/bank-accounts',
  crudRouter({
    model: 'bankAccount',
    module: MODULE,
    entityType: 'BankAccount',
    createSchema: createBankAccountSchema,
    updateSchema: updateBankAccountSchema,
    searchFields: ['accountName', 'bankName', 'accountNumber'],
    sortableFields: ['accountName', 'bankName'],
    defaultSort: { field: 'accountName', order: 'asc' },
  }),
)

/*
 * What else points at a store, beyond the relations this schema declares.
 * Other branches' tables (customer GRNs, job-work challans, purchase
 * returns, enquiries) hold store ids in the one shared database, and an
 * enquiry's would even be cleared without a word. Each is counted by name,
 * and a table not in this database is simply passed over.
 */
const WAREHOUSE_OTHER_USES: Array<{ table: string; columns: string[]; one: string; many: string }> = [
  { table: 'customer_grn', columns: ['warehouseId'], one: 'customer goods receipt', many: 'customer goods receipts' },
  { table: 'job_work_challans', columns: ['fromWarehouseId', 'toWarehouseId'], one: 'job-work challan', many: 'job-work challans' },
  { table: 'job_work_return_lines', columns: ['warehouseId'], one: 'job-work return line', many: 'job-work return lines' },
  { table: 'purchase_return_lines', columns: ['warehouseId'], one: 'purchase return line', many: 'purchase return lines' },
  { table: 'purchase_enquiries', columns: ['locationId'], one: 'purchase enquiry', many: 'purchase enquiries' },
]

async function warehouseOtherUses(id: string): Promise<string[]> {
  // Which of the tables this database has, asked once; then all counted together.
  const present = await prisma.$queryRawUnsafe<Array<{ t: string }>>(
    `select table_name as t from information_schema.tables where table_schema = 'ld_erp' and table_name = any($1)`,
    WAREHOUSE_OTHER_USES.map((u) => u.table),
  )
  const have = new Set(present.map((r) => r.t))
  const counts = await Promise.all(
    WAREHOUSE_OTHER_USES.filter((u) => have.has(u.table)).map(async (use) => {
      const where = use.columns.map((c) => `"${c}" = $1`).join(' or ')
      const [row] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
        `select count(*) as n from ld_erp."${use.table}" where ${where}`,
        id,
      )
      const n = Number(row?.n ?? 0)
      return n > 0 ? `${n} ${n === 1 ? use.one : use.many}` : null
    }),
  )
  return counts.filter((c): c is string => Boolean(c))
}

const WAREHOUSE_REFUSE = (one: string, many: string): DeleteUse => ({ one, many, then: 'refuse' })
/** Everything that records goods in, out of or held at a store: none of it can lose its store. */
const WAREHOUSE_USES: Record<string, DeleteUse> = {
  stockLedger: WAREHOUSE_REFUSE('stock entry', 'stock entries'),
  grnLines: WAREHOUSE_REFUSE('goods receipt line', 'goods receipt lines'),
  mrLines: WAREHOUSE_REFUSE('material requisition line', 'material requisition lines'),
  transfersOut: WAREHOUSE_REFUSE('transfer out', 'transfers out'),
  transfersIn: WAREHOUSE_REFUSE('transfer in', 'transfers in'),
  adjustments: WAREHOUSE_REFUSE('stock adjustment', 'stock adjustments'),
  purchaseOrders: WAREHOUSE_REFUSE('purchase order delivering here', 'purchase orders delivering here'),
  purchaseNotes: WAREHOUSE_REFUSE('purchase note', 'purchase notes'),
  supplierPayments: WAREHOUSE_REFUSE('supplier payment', 'supplier payments'),
}

/*
 * Deleting a store for good. Its stock history says where goods physically
 * were, so nothing that uses it is ever moved or cleared: moving the ledger
 * to another store would make both stores' stock wrong. A store is deleted
 * only when nothing at all uses it; otherwise it is deactivated instead.
 * These two run ahead of the CRUD to add the other branches' tables to what
 * the CRUD counts itself.
 */
router.get('/warehouses/:id/delete-check', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const [store, others] = await Promise.all([
    prisma.warehouse.findUnique({
      where: { id: req.params.id },
      select: { _count: { select: Object.fromEntries(Object.keys(WAREHOUSE_USES).map((k) => [k, true])) } },
    }),
    warehouseOtherUses(req.params.id),
  ])
  if (!store) throw new AppError('Warehouse not found', 404, 'NOT_FOUND')
  const counts = store._count as Record<string, number>
  const own = Object.entries(WAREHOUSE_USES)
    .filter(([key]) => counts[key] > 0)
    .map(([key, use]) => `${counts[key]} ${counts[key] === 1 ? use.one : use.many}`)
  res.json({ success: true, data: { move: [], blank: [], refuse: [...own, ...others] } })
})
router.delete('/warehouses/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, _res, next) => {
  if (req.query.permanent !== 'true') return next()
  const others = await warehouseOtherUses(req.params.id)
  if (others.length) {
    const store = await prisma.warehouse.findUnique({ where: { id: req.params.id }, select: { name: true } })
    throw new AppError(
      `${store?.name ?? 'This store'} is used by ${others.join(', ')}, so it cannot be deleted. Deactivate it instead.`,
      409,
      'IN_USE',
    )
  }
  next()
})


router.use(
  '/warehouses',
  crudRouter({
    model: 'warehouse',
    module: MODULE,
    entityType: 'Warehouse',
    createSchema: createWarehouseSchema,
    updateSchema: updateWarehouseSchema,
    // No two with the same name (ignoring capitals and spaces).
    uniqueFields: ['name'],
    injectOnCreate: currentCompanyId,
    searchFields: ['name', 'code'],
    sortableFields: ['name', 'code'],
    defaultSort: { field: 'name', order: 'asc' },
    // Any of it stops a delete; nothing is moved or cleared.
    permanentDelete: WAREHOUSE_USES,
    beforeSave: async (data, before) => {
      const purpose = data.purpose as string | undefined
      // A process floor is work in progress; a sample store is for samples, and
      // only a sample store is.
      const samples = (purpose ?? before?.purpose) === 'SAMPLING'
      if (before?.departmentId && data.kind && data.kind !== 'WIP') {
        throw new AppError(`${String(before.name)} is a process floor, so its stock is work in progress.`, 400, 'FLOOR_KIND')
      }
      if (samples) data.kind = 'SAMPLE'
      else if (data.kind === 'SAMPLE') {
        throw new AppError('Only a sample store holds samples. Set what the store is for to sample material instead.', 400, 'SAMPLE_KIND')
      } else if (purpose === 'GENERAL' && before?.kind === 'SAMPLE' && !data.kind) data.kind = 'GENERAL'
      if (purpose === 'SAMPLING' && before?.purpose !== 'SAMPLING' && !samplingEnabled()) {
        throw new AppError(
          'Sampling is not switched on here, so no store can be a sample store.',
          400,
          'SAMPLING_OFF',
        )
      }
      // What a store holds was put there under its old rules: bulk stock in a
      // sample store would be issued to samples, and a sample's material in a
      // general store would be drawn by production. Empty it first.
      if (before && purpose !== undefined && purpose !== before.purpose) {
        const [held] = await prisma.$queryRaw<Array<{ items: number }>>`
          SELECT COUNT(*)::int AS items FROM (
            SELECT 1 FROM ld_erp.stock_ledger
            WHERE "warehouseId" = ${String(before.id)}
            GROUP BY "itemId", ownership, "ownerCustomerId", "sizeId", grade
            HAVING SUM("inQty" - "outQty") <> 0
          ) AS stock`
        if ((held?.items ?? 0) > 0) {
          throw new AppError(
            `${String(before.name)} still holds stock of ${held.items} ${held.items === 1 ? 'item' : 'items'}. Move it out or use it up before changing what the store is for.`,
            409,
            'STORE_HOLDS_STOCK',
          )
        }
      }
      // A job work store stands for one job worker's floor (docs/15, D5): it names
      // them, and only a job work store does. Naming one makes the store job work.
      if (data.jobWorkerId && data.kind === undefined && before?.kind !== 'JOB_WORK') data.kind = 'JOB_WORK'
      const kind = (data.kind as string | undefined) ?? (before?.kind as string | undefined)
      const jobWorkerId = data.jobWorkerId !== undefined ? (data.jobWorkerId as string | null) : ((before?.jobWorkerId as string | null | undefined) ?? null)
      if (kind === 'JOB_WORK') await assertJobWorkerFor(jobWorkerId, String(data.name ?? before?.name ?? 'This store'))
      else if (jobWorkerId) {
        throw new AppError('Only a job work store stands for a job worker. Set its kind to Job work, or clear the job worker.', 400, 'NOT_JOB_WORK_STORE')
      }
      return { data }
    },
  }),
)

/** A job work store's job worker: named, and switched on as a job worker in Suppliers. */
async function assertJobWorkerFor(jobWorkerId: string | null, storeName: string) {
  if (!jobWorkerId) {
    throw new AppError(`${storeName} is a job work store: say which job worker's floor it stands for.`, 400, 'JOB_WORKER_REQUIRED')
  }
  const s = await prisma.supplier.findUnique({ where: { id: jobWorkerId }, select: { name: true, isJobWorker: true, isActive: true } })
  if (!s) throw new AppError('That job worker does not exist', 404, 'NOT_FOUND')
  if (!s.isJobWorker) {
    throw new AppError(`${s.name} is not marked as a job worker. Switch on "Job worker" for them in Masters → Suppliers first.`, 400, 'NOT_JOB_WORKER')
  }
  if (!s.isActive) throw new AppError(`${s.name} is switched off. Reactivate them in Masters → Suppliers first.`, 400, 'INACTIVE')
}

/**
 * The multi-brand plan's cost centres, on request: the departments it names
 * that are not there yet (Production, Quality Control, Administration,
 * Purchase, Sales & Marketing, Maintenance, Shared Overheads), and today's
 * departments rolled up under them — the four QC departments under Quality
 * Control, the production departments under Production, Accounts and HR &
 * Admin under Administration. A department already rolled up somewhere is
 * left where it is; nothing is renamed or merged, so routings are untouched.
 * Safe to run again.
 */
const STANDARD_COST_CENTRES: Array<{ name: string; parent?: string; under: string[] }> = [
  { name: 'Production', under: ['CUT', 'Cutting', 'FUS', 'Fusing', 'EMB', 'Embroidery', 'STI', 'Stitching', 'KAJ', 'Kaj Button', 'WSH', 'Washing', 'FIN', 'Finishing', 'PKG', 'Packing', 'JW', 'Job Work'] },
  { name: 'Quality Control', parent: 'Production', under: ['CUTQC', 'Cutting QC', 'EMBQC', 'Embroidery QC', 'LINEQC', 'Line QC', 'FINQC', 'Final QC'] },
  { name: 'Administration', under: ['ACC', 'Accounts', 'HR', 'HR & Admin'] },
  { name: 'Purchase', under: [] },
  { name: 'Sales & Marketing', under: [] },
  { name: 'Maintenance', under: [] },
  { name: 'Shared Overheads', under: [] },
]

router.post('/departments/standard-cost-centres', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { companyId } = (await currentCompanyId()) as { companyId: string }
  const created: string[] = []
  const linked: string[] = []
  const all = await prisma.department.findMany({ select: { id: true, name: true, code: true, parentId: true } })
  const byName = (n: string) => all.find((d) => d.name.trim().toLowerCase() === n.toLowerCase())
  for (const c of STANDARD_COST_CENTRES) {
    if (byName(c.name)) continue
    const code = await nextMasterCode('department', { name: c.name })
    const made = await prisma.department.create({ data: { companyId, name: c.name, code }, select: { id: true, name: true, code: true, parentId: true } })
    all.push(made)
    created.push(made.name)
  }
  for (const c of STANDARD_COST_CENTRES) {
    const top = byName(c.name)!
    if (c.parent && !top.parentId) {
      const parent = byName(c.parent)!
      await prisma.department.update({ where: { id: top.id }, data: { parentId: parent.id } })
      top.parentId = parent.id
      linked.push(`${top.name} → ${parent.name}`)
    }
    const wanted = new Set(c.under.map((u) => u.toLowerCase()))
    for (const d of all) {
      if (d.parentId || d.id === top.id) continue
      if (!wanted.has(d.code.toLowerCase()) && !wanted.has(d.name.trim().toLowerCase())) continue
      await prisma.department.update({ where: { id: d.id }, data: { parentId: top.id } })
      d.parentId = top.id
      linked.push(`${d.name} → ${top.name}`)
    }
  }
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'Department', entityId: 'standard-cost-centres', after: { created, linked } })
  res.json({
    success: true,
    message:
      created.length || linked.length
        ? `${created.length ? `Added ${created.join(', ')}. ` : ''}${linked.length ? `Rolled up: ${linked.join('; ')}.` : ''}`.trim()
        : 'Every cost centre is already there and rolled up.',
    data: { created, linked },
  })
})

router.use(
  '/departments',
  crudRouter({
    model: 'department',
    module: MODULE,
    entityType: 'Department',
    createSchema: createDepartmentSchema,
    updateSchema: updateDepartmentSchema,
    uniqueFields: ['name'],
    permanentDelete: DEPARTMENT_USES,
    injectOnCreate: currentCompanyId,
    searchFields: ['name', 'code'],
    sortableFields: ['name', 'code'],
    defaultSort: { field: 'name', order: 'asc' },
    // The counts say what a department is holding up before anyone renames or
    // deactivates it; the parent, what it rolls up into as a cost centre.
    include: {
      operations: true,
      parent: { select: { id: true, name: true } },
      _count: {
        select: Object.fromEntries(Object.keys(DEPARTMENT_USES).map((k) => [k, true])),
      },
    },
    beforeSave: async (data, before) => {
      // A department rolls up into another, never into itself or one below it.
      if (data.parentId) {
        const self = before ? String(before.id) : null
        let at: string | null = String(data.parentId)
        for (let guard = 0; at && guard < 50; guard++) {
          if (at === self) throw new AppError('A department cannot roll up into itself or into one that rolls up into it.', 400, 'PARENT_LOOP')
          const up: { parentId: string | null } | null = await prisma.department.findUnique({ where: { id: at }, select: { parentId: true } })
          if (!up) throw new AppError('That parent department does not exist', 400, 'BAD_PARENT')
          at = up.parentId
        }
      }
      return { data }
    },
    // A department is a process when the floor works in it: it has at least
    // one process in use under Routing Masters → Processes. Accounts, HR &
    // Admin and Store have none, so no "Process" box offers them. Adding a
    // process under a department makes it one; nothing else to keep up.
    afterRead: async (rows) =>
      rows.map((r) => ({
        ...r,
        isProcess: Array.isArray(r.operations) && (r.operations as Array<{ isActive: boolean }>).some((o) => o.isActive),
      })),
    filters: {
      // ?process=true: the departments that are processes; false, the others.
      process: {
        where: (v) =>
          v.includes('true')
            ? { operations: { some: { isActive: true } } }
            : v.includes('false')
              ? { operations: { none: { isActive: true } } }
              : {},
      },
    },
  }),
)

router.use(
  '/operations',
  crudRouter({
    model: 'operation',
    module: MODULE,
    entityType: 'Operation',
    createSchema: createOperationSchema,
    updateSchema: updateOperationSchema,
    searchFields: ['name', 'code'],
    sortableFields: ['name', 'code', 'smv', 'sortOrder', 'kind'],
    defaultSort: { field: 'sortOrder', order: 'asc' },
    // Where each process is used, so nobody switches off one a routing needs.
    include: {
      department: true,
      jobWorkExpenseItem: { select: { id: true, code: true, name: true } },
      _count: { select: { routingSteps: true, moSteps: true } },
    },
    // A process's own expense head for job worker bills must be an expense head.
    beforeSave: async (data) => {
      if (data.jobWorkExpenseItemId) {
        const head = await prisma.item.findFirst({
          where: {
            id: String(data.jobWorkExpenseItemId),
            category: { OR: [{ parentId: null, itemGroup: 'EXPENSES' }, { parent: { itemGroup: 'EXPENSES' } }] },
          },
          select: { id: true },
        })
        if (!head) throw new AppError('Pick an expense head (an item under Expenses) for job worker bills, or leave it blank.', 400, 'NOT_EXPENSE_HEAD')
      }
      return { data }
    },
    beforeDeactivate: async (before) => {
      const used = await prisma.routing.findMany({ where: { isActive: true, steps: { some: { operationId: before.id } } }, select: { name: true }, orderBy: { name: 'asc' } })
      if (used.length) {
        throw new AppError(
          `${before.name} is a stage in ${used.length === 1 ? 'routing' : 'routings'} ${used.map((r) => `"${r.name}"`).join(', ')}. Take it out of ${used.length === 1 ? 'that routing' : 'those routings'} in Masters → Routings first, then switch it off.`,
          409,
          'IN_USE',
        )
      }
    },
  }),
)

/**
 * The job work rate card (docs/15): optional; a process's own job-work rate is
 * used when no line here matches. Two lines for the same process, job worker
 * and style or category may not be in force on the same day, so an order never
 * has two rates to pick from at one level.
 */
router.use(
  '/job-work-rates',
  crudRouter({
    model: 'jobWorkRate',
    module: MODULE,
    entityType: 'JobWorkRate',
    createSchema: createJobWorkRateSchema,
    updateSchema: updateJobWorkRateSchema,
    searchFields: ['operation.name', 'jobWorker.name', 'style.name', 'style.code', 'itemCategory.name'],
    sortableFields: ['effectiveFrom', 'rate', 'createdAt'],
    defaultSort: { field: 'effectiveFrom', order: 'desc' },
    include: {
      operation: { select: { id: true, code: true, name: true } },
      jobWorker: { select: { id: true, code: true, name: true } },
      style: { select: { id: true, code: true, name: true } },
      itemCategory: { select: { id: true, name: true } },
    },
    permanentDelete: { orders: { one: 'job work order', many: 'job work orders', then: 'refuse' } },
    beforeSave: async (data, before) => {
      // Asked for, not stored: end the older line the day before this one starts.
      const endPrevious = data.endPrevious === true
      delete data.endPrevious
      const line = { ...(before ?? {}), ...data } as Record<string, unknown>
      const operation = await prisma.operation.findUnique({ where: { id: String(line.operationId) }, select: { name: true, isActive: true } })
      if (!operation) throw new AppError('That process does not exist', 404, 'NOT_FOUND')
      if (!operation.isActive) throw new AppError(`${operation.name} is switched off. Reactivate it in Masters → Processes first.`, 400, 'INACTIVE')
      if (line.jobWorkerId) await assertJobWorkerFor(String(line.jobWorkerId), 'A rate for a job worker')
      if (line.isActive === false) return { data }
      // Active lines in force on any of the same days, for exactly the same
      // process, job worker, style and category: an order would have two rates.
      const from = new Date(String(line.effectiveFrom))
      const to = line.effectiveTo ? new Date(String(line.effectiveTo)) : null
      const clashes = await prisma.jobWorkRate.findMany({
        where: {
          isActive: true,
          ...(before?.id ? { id: { not: String(before.id) } } : {}),
          operationId: String(line.operationId),
          jobWorkerId: (line.jobWorkerId as string | null) ?? null,
          styleId: (line.styleId as string | null) ?? null,
          itemCategoryId: (line.itemCategoryId as string | null) ?? null,
          ...(to ? { effectiveFrom: { lte: to } } : {}),
          OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
        },
        orderBy: { effectiveFrom: 'asc' },
        include: { jobWorker: { select: { name: true } }, style: { select: { name: true } }, itemCategory: { select: { name: true } } },
      })
      if (!clashes.length) return { data }
      const day = (d: Date) => d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
      const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
      const dayBefore = new Date(from.getTime() - 86_400_000)
      // An older line can be ended the day before this one starts only when it started before it.
      const endable = clashes.every((c) => dayKey(c.effectiveFrom) < dayKey(from))
      const first = clashes[0]
      const who = [first.jobWorker?.name ?? 'any job worker', first.style?.name ?? first.itemCategory?.name].filter(Boolean).join(' · ')
      if (!endPrevious) {
        throw new AppError(
          `${operation.name} · ${who} already has a rate from ${day(first.effectiveFrom)}${first.effectiveTo ? ` to ${day(first.effectiveTo)}` : ' with no end date'}. ` +
            (endable ? `End it on ${day(dayBefore)}, the day before this one starts: tick "End the older line" and save again.` : 'Change its dates first, or change it instead.'),
          409,
          'RATE_OVERLAP',
          { clashIds: clashes.map((c) => c.id), endOn: endable ? dayBefore : null },
        )
      }
      if (!endable) {
        throw new AppError(
          `${operation.name} · ${who}'s rate starts on ${day(first.effectiveFrom)}, not before this one, so it cannot be ended the day before this one starts. Change its dates instead.`,
          409,
          'CANNOT_END_PREVIOUS',
        )
      }
      for (const c of clashes) await prisma.jobWorkRate.update({ where: { id: c.id }, data: { effectiveTo: dayBefore } })
      return { data }
    },
  }),
)

router.use(
  '/machines',
  crudRouter({
    model: 'machine',
    module: MODULE,
    entityType: 'Machine',
    createSchema: createMachineSchema,
    updateSchema: updateMachineSchema,
    searchFields: ['name', 'machineNo', 'type', 'brand', 'model'],
    sortableFields: ['name', 'machineNo', 'createdAt', 'status'],
    defaultSort: { field: 'machineNo', order: 'asc' },
    include: { department: true },
  }),
)

router.use(
  '/uoms',
  crudRouter({
    model: 'uOM',
    module: MODULE,
    entityType: 'Unit',
    permanentDelete: UOM_USES,
    createSchema: createUomSchema,
    updateSchema: updateUomSchema,
    searchFields: ['name', 'symbol'],
    sortableFields: ['name', 'symbol'],
    defaultSort: { field: 'name', order: 'asc' },
    // How many items are counted in each unit, so nobody switches off Meter
    // without seeing how many items are bought in it.
    include: { _count: { select: { items: true } } },
    // Units are mostly added from inside an item form, by whoever is typing,
    // so "Mtr" and "mtr" must not become two units. Name and symbol are each
    // unique, ignoring case, and a clash is said under the box it is in.
    beforeSave: async (data, before) => {
      // The symbol is optional on the form. Every print and list shows one
      // beside a quantity, so a new unit without one is shown by its name.
      const filled = !before && !data.symbol && typeof data.name === 'string'
      if (filled) data = { ...data, symbol: data.name }
      for (const key of ['name', 'symbol'] as const) {
        const value = data[key]
        if (typeof value !== 'string' || !value) continue
        const same = { equals: value, mode: 'insensitive' as const }
        const clash = await prisma.uOM.findFirst({
          where: {
            ...(key === 'name' ? { name: same } : { symbol: same }),
            ...(before?.id ? { id: { not: String(before.id) } } : {}),
          },
          select: { name: true, symbol: true, isActive: true },
        })
        if (!clash) continue
        const off = clash.isActive ? '' : ' It is switched off; edit it to bring it back.'
        const message =
          key === 'name'
            ? `There is already a unit called ${clash.name} (${clash.symbol}).${off}`
            : `${clash.symbol} is already the symbol of ${clash.name}.${off}`
        // A symbol taken from the name is said under the name, the box that was typed in.
        throw new ZodError([{ code: 'custom', path: [filled ? 'name' : key], message }])
      }
      return { data }
    },
  }),
)

/*
 * HSN / SAC codes and the GST each carries.
 *
 * "Fill from items" starts the list off from the codes the item master
 * already uses, taking the rate those items carry. A code whose items
 * disagree (two rates on one code) or carry no rate at all is listed back
 * instead of guessed, for someone who knows to add by hand. Nothing is ever
 * overwritten: a code already in the list is left as it is.
 *
 * Ahead of the CRUD router, whose routes would otherwise take "from-items".
 */
router.post('/hsn-codes/from-items', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const [items, listed] = await Promise.all([
    prisma.item.findMany({
      where: { isActive: true, hsnCode: { not: null } },
      select: {
        name: true,
        hsnCode: true,
        taxRate: { select: { rate: true } },
        category: { select: { name: true, parent: { select: { name: true } } } },
      },
    }),
    prisma.hsnCode.findMany({ select: { code: true } }),
  ])
  const index = await loadHsnIndex(prisma)
  const known = new Set(listed.map((h) => h.code))

  const byCode = new Map<string, typeof items>()
  for (const it of items) {
    const code = (it.hsnCode ?? '').replace(/\s+/g, '')
    if (!code) continue
    byCode.set(code, [...(byCode.get(code) ?? []), it])
  }

  const created: Array<{ code: string; gstRate: number; description: string }> = []
  const skipped: Array<{ code: string; reason: string; items: number }> = []
  for (const [code, group] of [...byCode.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (known.has(code)) continue
    if (!/^[0-9]{4,8}$/.test(code)) {
      skipped.push({ code, reason: 'not 4 to 8 digits — correct it on the item', items: group.length })
      continue
    }
    const heading = findHsn(index, code)
    if (heading) {
      skipped.push({ code, reason: `already covered by ${heading.code}`, items: group.length })
      continue
    }
    const rates = [...new Set(group.filter((g) => g.taxRate).map((g) => Number(g.taxRate!.rate)))].sort((a, b) => a - b)
    if (rates.length === 0) {
      skipped.push({ code, reason: 'no item with this code has a GST rate', items: group.length })
      continue
    }
    if (rates.length > 1) {
      skipped.push({ code, reason: `its items carry ${rates.map((r) => r + '%').join(' and ')}`, items: group.length })
      continue
    }
    const names = [...new Set(group.map((g) => g.category?.name ?? g.name))]
    const description = names.join(', ').slice(0, 300)
    await prisma.hsnCode.create({
      data: { code, description, kind: code.startsWith('99') ? 'SERVICES' : 'GOODS', gstRate: rates[0] },
    })
    created.push({ code, gstRate: rates[0], description })
  }

  if (created.length) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'CREATE',
      entityType: 'HsnCode',
      entityId: 'from-items',
      after: { created },
    })
  }
  res.json({ success: true, data: { created, skipped } })
})

/*
 * Deleting an HSN / SAC code for good, only when nothing uses it.
 *
 * Most uses are the code written on an item or a document line, not a link,
 * so the CRUD's own check (links only) cannot see them; hsnUses reads every
 * column that holds a code. A code in use is refused, with where it is used:
 * those records keep their code, and making it inactive is the way to stop
 * it being offered. Ahead of the CRUD router, whose DELETE /:id still does the
 * deactivating.
 */
router.get('/hsn-codes/:id/delete-check', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const hsn = await prisma.hsnCode.findUnique({ where: { id: req.params.id }, select: { id: true, code: true } })
  if (!hsn) throw new AppError('HSN / SAC code not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: { move: [], blank: [], refuse: await hsnUses(hsn) } })
})

router.delete('/hsn-codes/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res, next) => {
  if (req.query.permanent !== 'true') return next()
  const before = await prisma.hsnCode.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('HSN / SAC code not found', 404, 'NOT_FOUND')
  const uses = await hsnUses(before)
  if (uses.length) {
    throw new AppError(
      `${before.code} is used by ${uses.join(', ')}, so it cannot be deleted. Make it inactive instead.`,
      409,
      'IN_USE',
    )
  }
  await prisma.hsnCode.delete({ where: { id: before.id } })
  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'HsnCode',
    entityId: before.id,
    before,
    after: { deleted: true },
  })
  res.json({ success: true, message: `${before.code} deleted.` })
})

/*
 * Masters → Dropdown Lists: the small lists the mill keeps for itself, one
 * table and one page for all of them. Names are unique within their list,
 * without regard to capitals, so the same reason cannot be offered twice.
 */
/*
 * "Add values already used on styles" (2 Dec 2026): the garment types,
 * collars, sleeves and fits styles already have that their list does not, for
 * a look first; then, on a press, added. Ahead of the CRUD, whose GET /:id
 * would otherwise take "used-on-styles" for an id.
 */
const styleListQuery = z.object({ list: z.enum(STYLE_LIST_KEYS as [string, ...string[]]) })
router.get('/dropdown-values/used-on-styles', requirePermission(MODULE, 'view'), async (req, res) => {
  const { list } = styleListQuery.parse(req.query)
  if (!isStyleList(list)) throw new AppError('Not a style list.', 400, 'NOT_STYLE_LIST')
  res.json({ success: true, data: { list, missing: await usedOnStyles(list) } })
})
router.post('/dropdown-values/used-on-styles', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const body = styleListQuery.extend({ labels: z.array(z.string().min(1).max(100)).max(500).optional() }).parse(req.body ?? {})
  if (!isStyleList(body.list)) throw new AppError('Not a style list.', 400, 'NOT_STYLE_LIST')
  const made = await addUsedOnStyles(body.list, body.labels)
  for (const v of made) {
    await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'DropdownValue', entityId: v.id, after: { list: body.list, ...v, from: 'values already used on styles' } })
  }
  const plural = STYLE_LISTS[body.list].plural.toLowerCase()
  res.status(made.length ? 201 : 200).json({
    success: true,
    message: made.length
      ? `Added ${made.length} to ${plural}: ${made.map((v) => v.label).join(', ')}.`
      : `Nothing to add: every value the styles use is already in ${plural}.`,
    data: { made },
  })
})

/*
 * Cities and States from a spreadsheet (21 Dec 2026): the States template
 * comes with every GST state, the Cities one with every city on a party.
 * Checked first, then all or nothing. Ahead of the CRUD, whose GET /:id
 * would otherwise take "import-template" for an id.
 */
const locationListQuery = z.object({ list: z.enum(locationImport.LOCATION_LISTS) })
router.get('/dropdown-values/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { list } = locationListQuery.parse(req.query)
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await locationImport.buildTemplate(list, withCurrent)
  const noun = list === 'STATE' ? 'states' : 'cities'
  const name = withCurrent ? (list === 'STATE' ? 'gst-states.xlsx' : 'cities-with-current-list.xlsx') : `${noun}-import-template.xlsx`
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/dropdown-values/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { list } = locationListQuery.parse(req.query)
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await locationImport.readSheet(list, Buffer.from(file, 'base64'), fileName)
  const plans = await locationImport.planImport(list, rows)
  const summary = {
    rows: plans.length,
    added: plans.filter((p) => p.plan.action === 'new').length,
    codes: plans.filter((p) => p.plan.action === 'code').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const made = await locationImport.runImport(list, plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'DropdownValueImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { list, fileName, created: made.created.map((v) => v.label), coded: made.coded },
  })
  res.status(made.created.length ? 201 : 200).json({
    success: true,
    message: locationImport.importMessage(list, made),
    data: made,
  })
})

/*
 * A Wash care option (5 Dec 2026): renaming it renames it on every style that
 * has it, in the same transaction; changing its symbol changes every such
 * style's tag, and the message names them. Anything else carries on below.
 */
router.patch('/dropdown-values/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res, next) => {
  const before = await prisma.dropdownValue.findUnique({ where: { id: req.params.id } })
  if (before?.list !== 'WASH_CARE') return next()
  // Its list stays its list: a value never moves to another.
  const parsed = updateDropdownValueSchema.parse({ ...(req.body ?? {}), list: before.list }) as Record<string, unknown>
  const data = await dropdownValueOnSave(parsed, before as unknown as Record<string, unknown>)
  delete data.list
  const { updated, renamedOn, symbolOn } = await saveWashCareOption(before.id, data, before)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'DropdownValue', entityId: before.id, before, after: updated })
  if (renamedOn.length) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'Style',
      entityId: `DROPDOWN-${before.id}`,
      before: { washCare: before.label, styles: renamedOn },
      after: { washCare: updated.label, styles: renamedOn },
    })
  }
  const said = [
    renamedOn.length
      ? `Wash care "${before.label}" is now "${updated.label}", on ${renamedOn.length} ${renamedOn.length === 1 ? 'style' : 'styles'} too: ${someCodes(renamedOn)}.`
      : '',
    symbolOn.length ? `Symbol changed. ${symbolOn.length} ${symbolOn.length === 1 ? 'style prints' : 'styles print'} the new one: ${someCodes(symbolOn)}.` : '',
  ].filter(Boolean)
  res.json({
    success: true,
    message: said.length ? said.join(' ') : 'Wash care saved.',
    // For the screen, only when styles followed: the Dropdown Lists page shows it after the form closes.
    ...(said.length ? { notice: said.join(' ') } : {}),
    data: { ...updated, stylesRenamed: renamedOn },
  })
})

/*
 * Deleting a Wash care option for good while a style has it is refused,
 * naming the styles: they keep the name as text, which the database's own
 * links (and so the CRUD's in-use check) cannot see. Switching it off is
 * still allowed. Anything else carries on to the CRUD, its Admin rule too.
 */
const washCareInUse = async (req: AuthRequest) => {
  const value = await prisma.dropdownValue.findUnique({ where: { id: req.params.id }, select: { list: true, label: true } })
  if (value?.list !== 'WASH_CARE') return null
  const styles = await stylesWithWashCare(value.label)
  return styles.length ? { label: value.label, codes: styles.map((s) => s.code) } : null
}
const assertAdmin = (req: AuthRequest) => {
  if (!req.user?.superAdmin && !isAdmin(req.user)) {
    throw new AppError('Only an Admin or Super Admin can delete a dropdownvalue for good. Deactivate it instead.', 403, 'ADMIN_ONLY')
  }
}
router.get('/dropdown-values/:id/delete-check', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res, next) => {
  const used = await washCareInUse(req)
  if (!used) return next()
  assertAdmin(req)
  res.json({ success: true, data: { move: [], blank: [], refuse: [onStyles(used.codes)] } })
})
router.delete('/dropdown-values/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res, next) => {
  if (req.query.permanent !== 'true') return next()
  const used = await washCareInUse(req)
  if (!used) return next()
  assertAdmin(req)
  throw new AppError(`${used.label} is on ${onStyles(used.codes)}. Take it off them first, or switch it off instead.`, 409, 'IN_USE')
})

/*
 * Renaming a garment type, collar, sleeve or fit renames it on every style
 * that has it, in the same transaction, so no style is left with a word the
 * list no longer has. Return reasons carry on through the CRUD below.
 */
router.patch('/dropdown-values/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res, next) => {
  const before = await prisma.dropdownValue.findUnique({ where: { id: req.params.id } })
  if (!before || !isStyleList(before.list)) return next()
  // Its list stays its list: a value never moves to another.
  const parsed = updateDropdownValueSchema.parse({ ...(req.body ?? {}), list: before.list }) as Record<string, unknown>
  const data = await dropdownValueOnSave(parsed, before as unknown as Record<string, unknown>)
  delete data.list
  const { updated, styles } = await renameStyleListValue(before.id, before.list, data, before.label)
  await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'DropdownValue', entityId: before.id, before, after: updated })
  const { field, label } = STYLE_LISTS[before.list]
  if (styles.length) {
    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'Style',
      entityId: `DROPDOWN-${before.id}`,
      before: { [field]: before.label, styles: styles.map((s) => s.code) },
      after: { [field]: updated.label, styles: styles.map((s) => s.code) },
    })
  }
  res.json({
    success: true,
    message: styles.length
      ? `${label} "${before.label}" is now "${updated.label}", on ${styles.length} ${styles.length === 1 ? 'style' : 'styles'} too: ${styles.map((s) => s.code).join(', ')}.`
      : `${label} saved.`,
    data: { ...updated, stylesRenamed: styles.map((s) => s.code) },
  })
})

router.use(
  '/dropdown-values',
  crudRouter({
    model: 'dropdownValue',
    readableAlsoBy: SAMPLE_STYLE_MAKERS,
    module: MODULE,
    entityType: 'DropdownValue',
    createSchema: createDropdownValueSchema,
    updateSchema: updateDropdownValueSchema,
    searchFields: ['label'],
    sortableFields: ['label', 'sortOrder', 'createdAt'],
    defaultSort: { field: 'label', order: 'asc' },
    filters: {
      list: { where: (v) => ({ list: { in: v } }) },
    },
    // Spaces tidied, and one its list already has (capitals and extra spaces
    // ignored) refused; a garment type gets its short code (lib/styleLists).
    beforeSave: async (data, before) => ({ data: await dropdownValueOnSave(data, before) }),
  }),
)

/*
 * Measurement points (owner, 15 Dec 2026): what a sample's Measurements part
 * picks from, with the garment types each is for, a default tolerance and
 * unit, and how to measure it. Read by whoever makes samples; a sample keeps
 * a point by its name, so deleting one leaves every sample as it was.
 */
router.use(
  '/measurement-parameters',
  crudRouter({
    model: 'measurementParameter',
    readableAlsoBy: SAMPLE_STYLE_MAKERS,
    module: MODULE,
    entityType: 'MeasurementParameter',
    createSchema: createMeasurementParameterSchema,
    updateSchema: updateMeasurementParameterSchema,
    uniqueFields: ['name'],
    searchFields: ['name', 'howToMeasure'],
    sortableFields: ['sortOrder', 'name', 'createdAt'],
    defaultSort: { field: 'sortOrder', order: 'asc' },
  }),
)

router.use(
  '/hsn-codes',
  crudRouter({
    model: 'hsnCode',
    module: MODULE,
    entityType: 'HsnCode',
    createSchema: createHsnCodeSchema,
    updateSchema: updateHsnCodeSchema,
    uniqueFields: ['code'],
    searchFields: ['code', 'description', 'notes'],
    sortableFields: ['code', 'description', 'gstRate', 'createdAt'],
    defaultSort: { field: 'code', order: 'asc' },
    filters: {
      kind: { where: (v) => ({ kind: { in: v.filter((k) => k === 'GOODS' || k === 'SERVICES') } }), facets: ['kind'] },
    },
    facets: ['kind'],
  }),
)

/*
 * Two levels, main category and sub-category, and never a loop.
 *
 * A category could be made its own parent, or A put under B under A, and the
 * list then read "Cat A / Cat A"; a sub-category could go under another
 * sub-category, which no item picker offers. So the parent has to be a main
 * category, not the category itself, and a main category that has
 * sub-categories cannot itself be moved under another. Ahead of the CRUD.
 */
async function checkCategoryParent(req: AuthRequest, _res: unknown, next: (err?: unknown) => void) {
  const parentId = (req.body ?? {}).parentId as string | null | undefined
  if (!parentId) return next()
  const selfId = req.params.id as string | undefined
  if (selfId && parentId === selfId) {
    throw new ZodError([{ code: 'custom', path: ['parentId'], message: 'A category cannot sit under itself.' }])
  }
  const parent = await prisma.itemCategory.findUnique({
    where: { id: parentId },
    select: { name: true, parentId: true },
  })
  if (!parent) {
    throw new ZodError([{ code: 'custom', path: ['parentId'], message: 'That category no longer exists.' }])
  }
  if (parent.parentId) {
    throw new ZodError([
      {
        code: 'custom',
        path: ['parentId'],
        message: `${parent.name} is itself a sub-category. Pick a main category.`,
      },
    ])
  }
  if (selfId) {
    const children = await prisma.itemCategory.count({ where: { parentId: selfId } })
    if (children > 0) {
      throw new ZodError([
        {
          code: 'custom',
          path: ['parentId'],
          message: `This category has ${children} sub-${children === 1 ? 'category' : 'categories'} of its own, so it has to stay a main category.`,
        },
      ])
    }
  }
  next()
}
router.post('/item-categories', requirePermission(MODULE, 'create'), checkCategoryParent)
router.patch('/item-categories/:id', requirePermission(MODULE, 'edit'), checkCategoryParent)

/*
 * Categories from a spreadsheet, the same way as items: check first, then all
 * or nothing. It makes categories and sets their departments; it never
 * touches an item. Ahead of the CRUD, for the same reason as the items one.
 */
router.get('/item-categories/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await categoryImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'categories-with-current-list.xlsx' : 'categories-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/item-categories/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await categoryImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await categoryImport.planImport(rows)

  // Changing the department of a category already there is an edit.
  if (plans.some((p) => p.setDepartment) && !userCan(req.user, MODULE, 'edit')) {
    throw new AppError(
      'This sheet changes the department of categories already in the system, and your role cannot edit them. Leave Department empty on those rows.',
      403,
      'NO_EDIT_RIGHT',
    )
  }

  const summary = {
    rows: plans.length,
    newMains: plans.filter((p) => p.newMain).length,
    newSubs: plans.filter((p) => p.newSub).length,
    departmentsSet: plans.filter((p) => p.setDepartment).length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }

  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const done = await categoryImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'ItemCategoryImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created: done.made, departmentsSet: done.departmentsSet },
  })
  const parts = [
    done.mains ? `${done.mains} new ${done.mains === 1 ? 'category' : 'categories'}` : '',
    done.subs ? `${done.subs} new ${done.subs === 1 ? 'sub-category' : 'sub-categories'}` : '',
    done.departmentsSet ? `${done.departmentsSet} ${done.departmentsSet === 1 ? 'department' : 'departments'} set` : '',
  ].filter(Boolean)
  res.status(201).json({
    success: true,
    message: parts.length
      ? `Imported ${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' and ' : ''}${parts[parts.length - 1]}.`
      : 'Nothing to import: every row is already in the system.',
    data: { summary, created: done.made, departmentsSet: done.departmentsSet },
  })
})

router.use(
  '/item-categories',
  crudRouter({
    model: 'itemCategory',
    module: MODULE,
    entityType: 'ItemCategory',
    createSchema: createItemCategorySchema,
    updateSchema: updateItemCategorySchema,
    // No two with the same name (ignoring capitals and spaces).
    uniqueFields: ['name'],
    // "fabric" finds Fabric's sub-categories too.
    searchFields: ['name', 'parent.name'],
    // A main category's tab is picked or follows from its name; a sub-category
    // takes its main category's. Changing it moves the sub-categories along,
    // and is refused while items filed there would not fit the new tab.
    // "Usual package" picked from Units of Measure: its kind follows from the unit's name.
    // A new sub-category is handed over on requisitions as its main category is, unless set (28 Dec 2026).
    beforeSave: async (data, before) => ({ data: await issueModeOnSave(prisma, await categoryGroupOnSave(packUnitOnSave(data, before), before), before) }),
    filters: {
      // A main category, with everything under it.
      categoryId: {
        where: (v) => ({ OR: [{ id: { in: v } }, { parentId: { in: v } }] }),
        facets: ['parentId'],
      },
      // The tab of Items & Products it is under.
      itemGroup: {
        where: (v) => ({ itemGroup: { in: v.filter((g) => ITEM_GROUPS.has(g)) as ItemGroup[] } }),
        facets: ['itemGroup'],
      },
      level: {
        where: (v) =>
          v.includes('main') && v.includes('sub')
            ? {}
            : v.includes('main')
              ? { parentId: null }
              : { parentId: { not: null } },
        facets: ['parentId'],
      },
      // A category's own department, or, for a main category, any of its
      // sub-categories'. 'none' is a category with none set.
      departmentId: {
        where: (v) => {
          const ids = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (ids.length) {
            or.push({ departmentId: { in: ids } }, { children: { some: { departmentId: { in: ids } } } })
          }
          if (v.includes('none')) or.push({ departmentId: null, children: { none: { departmentId: { not: null } } } })
          return { OR: or }
        },
        facets: ['departmentId'],
      },
    },
    facets: ['parentId', 'departmentId', 'itemGroup'],
    /*
     * Deleting for good. An item must have a category, so its items move to
     * the one the person picks. A main category with sub-categories under it
     * is refused until they are deleted or moved: taking them along to another
     * category, unasked, would re-file every item beneath them.
     */
    permanentDelete: {
      children: { one: 'sub-category', many: 'sub-categories', then: 'refuse' },
      items: { one: 'item', many: 'items', model: 'item', field: 'categoryId', then: 'move' },
    },
    // Counted the way the filter matches: a category counts once for its own
    // department and each of its sub-categories', so "Cutting 9" is Fabric
    // and its eight sub-categories, the nine rows the filter then shows.
    customFacets: {
      departmentId: async (where) => {
        const rows = await prisma.itemCategory.findMany({
          where,
          select: { departmentId: true, children: { select: { departmentId: true } } },
        })
        const counts: Record<string, number> = {}
        for (const r of rows) {
          const depts = new Set(
            [r.departmentId, ...r.children.map((c) => c.departmentId)].filter((d): d is string => Boolean(d)),
          )
          if (depts.size === 0) counts.none = (counts.none ?? 0) + 1
          for (const d of depts) counts[d] = (counts[d] ?? 0) + 1
        }
        return counts
      },
    },
    sortableFields: ['name'],
    defaultSort: { field: 'name', order: 'asc' },
    include: {
      parent: true,
      department: { select: { id: true, name: true } },
      children: { include: { department: { select: { id: true, name: true } } } },
      // The colours and sizes its items come in (lib/variants), shown beside it.
      parameters: { orderBy: { sortOrder: 'asc' }, select: { parameter: { select: { id: true, name: true, code: true } } } },
    },
  }),
)

/**
 * A brand's save, checked: its code (made from the name when left out), the
 * default brand (only one of our own, switched on, and never left without
 * one), its finished-goods store (a store, not a process floor or a sample
 * store) and its profit centre's name (free). The profit centre name and the
 * default flag are written after the save, by `brandAfterSave`.
 */
async function brandBeforeSave(data: Record<string, unknown>, before?: Record<string, unknown>) {
  const { profitCentreName, isDefault, ...out } = data
  const type = String(out.type ?? before?.type ?? '')
  const name = String(out.name ?? before?.name ?? '')

  if (!before && !out.code) out.code = await nextBrandCode(name, type)
  if (before && !out.code) delete out.code

  // Our own brands number their sales orders, quotations and MOs under a
  // document prefix (lib/brandNumber): the code when none is given and it
  // fits. A customer's brand numbers nothing.
  if (out.docPrefix === '') out.docPrefix = null
  if (type === 'CUSTOM') out.docPrefix = null
  else if (!before && !out.docPrefix && DOC_PREFIX_PATTERN.test(String(out.code ?? ''))) out.docPrefix = out.code
  // A new brand of our own numbers under its prefix: one its code cannot stand in for (too long, or with digits) is asked for.
  if (type !== 'CUSTOM' && !before && !out.docPrefix)
    throw new AppError(`Give ${name} a document prefix: its code ${String(out.code ?? '')} cannot be used. ${DOC_PREFIX_RULE}`, 400, 'DOC_PREFIX_NEEDED')
  if (out.docPrefix && out.docPrefix !== before?.docPrefix) {
    const clash = await prisma.brand.findFirst({
      where: { docPrefix: String(out.docPrefix), ...(before ? { id: { not: String(before.id) } } : {}) },
      select: { name: true },
    })
    if (clash) throw new AppError(`${clash.name} already numbers its orders ${out.docPrefix}-…. Give this brand a document prefix of its own.`, 409, 'DOC_PREFIX_TAKEN')
  }

  if (isDefault === true) {
    if (type === 'CUSTOM') throw new AppError("A customer's brand cannot be the default brand. Pick one of your own.", 400, 'DEFAULT_BRAND')
    if ((out.isActive ?? before?.isActive) === false) throw new AppError('Switch the brand on before making it the default.', 400, 'DEFAULT_BRAND')
  } else if (isDefault === false && before?.isDefault) {
    throw new AppError(`${before.name} is the default brand. To change that, make another brand the default.`, 409, 'DEFAULT_BRAND')
  }
  if (before?.isDefault && type === 'CUSTOM') {
    throw new AppError(`${before.name} is the default brand, so it stays one of your own.`, 409, 'DEFAULT_BRAND')
  }

  if (out.defaultWarehouseId === '') out.defaultWarehouseId = null
  if (out.defaultWarehouseId) {
    const w = await prisma.warehouse.findUnique({
      where: { id: String(out.defaultWarehouseId) },
      select: { name: true, isActive: true, departmentId: true, purpose: true },
    })
    if (!w) throw new AppError('That store does not exist', 400, 'BAD_STORE')
    if (!w.isActive) throw new AppError(`${w.name} is switched off`, 400, 'BAD_STORE')
    if (w.departmentId) throw new AppError(`${w.name} is a process floor. Pick the store its finished goods are kept in.`, 400, 'BAD_STORE')
    if (w.purpose === 'SAMPLING') throw new AppError(`${w.name} holds samples. Pick the store its finished goods are kept in.`, 400, 'BAD_STORE')
  }

  const wanted = typeof profitCentreName === 'string' ? profitCentreName.trim() : ''
  if (wanted) {
    const own = before ? await prisma.costCentre.findUnique({ where: { brandId: String(before.id) }, select: { id: true } }) : null
    const clash = await prisma.costCentre.findFirst({
      where: { name: { equals: wanted, mode: 'insensitive' }, ...(own ? { id: { not: own.id } } : {}) },
      select: { name: true },
    })
    if (clash) throw new AppError(`There is already a profit centre called ${clash.name}.`, 409, 'NAME_TAKEN')
  }
  return { data: out }
}

/**
 * What follows a brand's save: the default switched over in one step (the
 * old default off, this one on), and an own brand's profit centre made if it
 * has none, with the brand's code, the name given and its on/off state.
 */
async function brandAfterSave(saved: Record<string, any>, input: Record<string, unknown>) {
  if (input.isDefault === true && !saved.isDefault) {
    await prisma.$transaction([
      prisma.brand.updateMany({ where: { isDefault: true, id: { not: saved.id } }, data: { isDefault: false } }),
      prisma.brand.update({ where: { id: saved.id }, data: { isDefault: true } }),
    ])
  }
  if (saved.type === 'CUSTOM') return
  // A fresh install has no default yet: LD Cotton Mills takes it when it is
  // added, or the first own brand does — whichever comes first. It can be
  // moved to another brand afterwards.
  if (saved.isActive && !(await prisma.brand.count({ where: { isDefault: true } }))) {
    const others = await prisma.brand.count({ where: { type: { not: 'CUSTOM' }, isActive: true, id: { not: saved.id } } })
    if (/ld\s*cotton/i.test(String(saved.name)) || others === 0) {
      await prisma.brand.update({ where: { id: saved.id }, data: { isDefault: true } })
    }
  }
  const wanted = typeof input.profitCentreName === 'string' ? input.profitCentreName.trim() : ''
  const centre = await prisma.costCentre.findUnique({ where: { brandId: saved.id } })
  if (!centre) {
    let name = wanted || saved.name
    for (let n = 2; await prisma.costCentre.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } }); n++) {
      name = `${wanted || saved.name} (${n})`
    }
    await prisma.costCentre.create({ data: { name, code: saved.code, brandId: saved.id, isActive: saved.isActive } })
    return
  }
  const data: Record<string, unknown> = {}
  if (centre.code !== saved.code) data.code = saved.code
  if (centre.isActive !== saved.isActive) data.isActive = saved.isActive
  if (wanted && wanted !== centre.name) data.name = wanted
  if (Object.keys(data).length) await prisma.costCentre.update({ where: { id: centre.id }, data })
}

router.use(
  '/brands',
  crudRouter({
    model: 'brand',
    module: MODULE,
    entityType: 'Brand',
    createSchema: createBrandSchema,
    updateSchema: updateBrandSchema,
    injectOnCreate: currentCompanyId,
    // How many orders carry each brand, so nobody switches one off unaware;
    // its profit centre in Accounts, and its finished-goods store.
    include: {
      _count: { select: { salesOrders: true, manufacturingOrders: true } },
      costCentre: { select: { id: true, name: true, code: true } },
      defaultWarehouse: { select: { id: true, name: true } },
    },
    searchFields: ['name', 'description', 'code'],
    sortableFields: ['name', 'code', 'createdAt'],
    defaultSort: { field: 'name', order: 'asc' },
    uniqueFields: ['code'],
    // In House Brands (our own) and customers' brands (Custom) are listed apart.
    filters: {
      type: { where: (v) => ({ type: { in: v.filter((t) => ['LD_COTTON_MILLS', 'VHAGAR', 'CUSTOM'].includes(t)) } }) },
      own: { where: (v) => (v.includes('true') ? { type: { not: 'CUSTOM' } } : {}) },
    },
    beforeSave: brandBeforeSave,
    afterSave: brandAfterSave,
    beforeDeactivate: async (before) => {
      if (before.isDefault) {
        throw new AppError(`${before.name} is the default brand: B2B and job work are booked under it. Make another brand the default first.`, 409, 'DEFAULT_BRAND')
      }
    },
  }),
)

// ─────────────────────────────────────────────────────────────
// Shop floor and commercial masters
// ─────────────────────────────────────────────────────────────

/*
 * A size run is edited as one thing: its name and every size in it, as rows
 * in the order they go across a cutting sheet, saved together. A size's
 * position is its row's place in the list, so nobody types sequence numbers.
 *
 * A size kept is updated where it stands, because orders, BOMs, stock and
 * bundles point at it (a new code shows on them too). A row taken out is
 * deleted, but not one any of those use: that document would lose its size.
 */
const SIZE_USES = {
  soLineSizes: ['sales order line', 'sales order lines'],
  moLineSizes: ['manufacturing order line', 'manufacturing order lines'],
  bomLineSizes: ['BOM line', 'BOM lines'],
  baseSizeBoms: ['BOM as its base size', 'BOMs as their base size'],
  stockLedger: ['stock entry', 'stock entries'],
  fgrLines: ['finished goods receipt line', 'finished goods receipt lines'],
  challanSizes: ['delivery challan line', 'delivery challan lines'],
  creditSizes: ['credit note line', 'credit note lines'],
  transferLines: ['stock transfer line', 'stock transfer lines'],
  adjustmentLines: ['stock adjustment line', 'stock adjustment lines'],
  jobWorkLines: ['job-work challan line', 'job-work challan lines'],
  bundles: ['bundle', 'bundles'],
} as const
type SizeUse = keyof typeof SIZE_USES
const SIZE_USE_COUNT = Object.fromEntries(Object.keys(SIZE_USES).map((k) => [k, true])) as Record<SizeUse, true>

/** How many documents use a size, and which, e.g. "12 sales order lines, 1 bundle". */
function sizeUses(counts: Record<SizeUse, number>) {
  const keys = (Object.keys(SIZE_USES) as SizeUse[]).filter((k) => counts[k] > 0)
  return {
    uses: keys.reduce((s, k) => s + counts[k], 0),
    usedOn: keys.map((k) => `${counts[k]} ${SIZE_USES[k][counts[k] === 1 ? 0 : 1]}`).join(', ') || null,
  }
}

/** A run's sizes in order, each with what uses it, for the run's form. */
router.get('/size-groups/:id/sizes', requirePermission(MODULE, 'view'), async (req, res) => {
  const sizes = await prisma.size.findMany({
    where: { sizeGroupId: req.params.id },
    orderBy: { sequence: 'asc' },
    include: { _count: { select: SIZE_USE_COUNT } },
  })
  res.json({
    success: true,
    data: sizes.map(({ _count, ...s }) => ({ ...s, ...sizeUses(_count) })),
  })
})

async function saveSizeRun(req: AuthRequest, id: string | null) {
  const data = sizeRunSchema.parse(req.body)
  const name = data.name.trim()
  if (!name) throw new AppError('Give the size run a name.', 400, 'VALIDATION_ERROR')
  const clash = await prisma.sizeGroup.findFirst({
    where: { name: { equals: name, mode: 'insensitive' }, ...(id ? { NOT: { id } } : {}) },
    select: { id: true },
  })
  if (clash) throw new AppError(`There is already a size run called ${name}.`, 409, 'DUPLICATE_ENTRY')

  const rows = data.sizes.map((s, i) => ({ id: s.id || null, code: s.code, label: s.label || s.code, sequence: i + 1 }))
  // "XL" and "xl" are the same size to anyone reading a cutting sheet.
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.code.toUpperCase())) throw new AppError(`${r.code} is in the list twice.`, 400, 'DUPLICATE_SIZE')
    seen.add(r.code.toUpperCase())
  }

  const before = id
    ? await prisma.sizeGroup.findUnique({
        where: { id },
        include: { sizes: { orderBy: { sequence: 'asc' }, include: { _count: { select: SIZE_USE_COUNT } } } },
      })
    : null
  if (id && !before) throw new AppError('Size run not found', 404, 'NOT_FOUND')
  const old = new Map((before?.sizes ?? []).map((s) => [s.id, s]))
  const stray = rows.find((r) => r.id && !old.has(r.id))
  if (stray) {
    throw new AppError(`${stray.code} is no longer in this size run. Close the form and open it again.`, 409, 'STALE')
  }
  const kept = new Set(rows.map((r) => r.id))
  const gone = (before?.sizes ?? []).filter((s) => !kept.has(s.id))
  const inUse = gone.map((s) => ({ s, ...sizeUses(s._count) })).filter((x) => x.uses > 0)
  if (inUse.length) {
    throw new AppError(
      `${inUse.map((x) => `${x.s.label} is on ${x.usedOn}`).join('; ')}, so it cannot be taken out of the run.`,
      409,
      'SIZE_IN_USE',
    )
  }

  const after = await prisma.$transaction(
    async (tx) => {
      const run = { name, gender: data.gender ?? null, ...(data.isActive !== undefined ? { isActive: data.isActive } : {}) }
      const group = id ? await tx.sizeGroup.update({ where: { id }, data: run }) : await tx.sizeGroup.create({ data: run })
      if (gone.length) await tx.size.deleteMany({ where: { id: { in: gone.map((s) => s.id) } } })
      // Codes may swap between rows (S and M typed the wrong way round), and
      // a run cannot hold a code twice even for a moment, so the sizes being
      // renamed step aside first.
      const renamed = rows.filter((r) => r.id && old.get(r.id)!.code !== r.code)
      for (const r of renamed) await tx.size.update({ where: { id: r.id! }, data: { code: `~${r.id}` } })
      for (const r of rows) {
        const was = r.id ? old.get(r.id)! : null
        if (!was) {
          await tx.size.create({ data: { sizeGroupId: group.id, code: r.code, label: r.label, sequence: r.sequence } })
        } else if (was.code !== r.code || was.label !== r.label || was.sequence !== r.sequence) {
          await tx.size.update({ where: { id: was.id }, data: { code: r.code, label: r.label, sequence: r.sequence } })
        }
      }
      return tx.sizeGroup.findUniqueOrThrow({
        where: { id: group.id },
        include: { sizes: { orderBy: { sequence: 'asc' } }, _count: { select: { styles: true } } },
      })
    },
    { timeout: 20000 },
  )

  await writeAuditLog(req, {
    module: MODULE,
    action: id ? 'UPDATE' : 'CREATE',
    entityType: 'SizeGroup',
    entityId: after.id,
    ...(before ? { before: { ...before, sizes: before.sizes.map(({ _count, ...s }) => s) } } : {}),
    after,
  })
  return after
}

router.post('/size-groups/with-sizes', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const run = await saveSizeRun(req, null)
  res.status(201).json({ success: true, message: `${run.name} saved with ${run.sizes.length} sizes.`, data: run })
})

router.patch('/size-groups/:id/with-sizes', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const run = await saveSizeRun(req, req.params.id)
  res.json({ success: true, message: `${run.name} saved with ${run.sizes.length} sizes.`, data: run })
})

router.use(
  '/size-groups',
  crudRouter({
    model: 'sizeGroup',
    readableAlsoBy: SAMPLE_STYLE_MAKERS,
    module: MODULE,
    entityType: 'SizeGroup',
    createSchema: createSizeGroupSchema,
    updateSchema: updateSizeGroupSchema,
    // "xl" finds every run with an XL in it.
    searchFields: ['name', 'sizes.some.label'],
    sortableFields: ['name'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { sizes: { orderBy: { sequence: 'asc' } }, _count: { select: { styles: true } } },
    filters: {
      gender: {
        where: (v) => {
          const values = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (values.length) or.push({ gender: { in: values } })
          if (v.includes('none')) or.push({ gender: null })
          return { OR: or }
        },
        facets: ['gender'],
      },
      // Runs holding any of the sizes picked.
      size: { where: (v) => ({ sizes: { some: { label: { in: v } } } }), facets: ['size'] },
      // Whether any style is cut in it.
      use: {
        where: (v) =>
          v.includes('used') && v.includes('unused')
            ? {}
            : v.includes('used')
              ? { styles: { some: {} } }
              : { styles: { none: {} } },
        facets: ['use'],
      },
    },
    facets: ['gender', 'size', 'use'],
    customFacets: {
      size: async (where) => {
        const rows = await prisma.sizeGroup.findMany({ where, select: { sizes: { select: { label: true } } } })
        const counts: Record<string, number> = {}
        for (const r of rows) for (const l of new Set(r.sizes.map((x) => x.label))) counts[l] = (counts[l] ?? 0) + 1
        return counts
      },
      use: async (where) => {
        const [used, unused] = await Promise.all([
          prisma.sizeGroup.count({ where: { AND: [where, { styles: { some: {} } }] } }),
          prisma.sizeGroup.count({ where: { AND: [where, { styles: { none: {} } }] } }),
        ])
        return { used, unused }
      },
    },
  }),
)

router.use(
  '/sizes',
  crudRouter({
    model: 'size',
    module: MODULE,
    entityType: 'Size',
    createSchema: createSizeSchema,
    updateSchema: updateSizeSchema,
    searchFields: ['code', 'label'],
    sortableFields: ['sequence', 'code'],
    defaultSort: { field: 'sequence', order: 'asc' },
    // Sizes have no active flag: one is deleted, never deactivated. But order,
    // manufacturing order and BOM lines point at the size itself, so one in
    // use cannot go: its lines would lose their size (or a BOM its base size,
    // silently). The delete says what uses it instead.
    softDelete: false,
    permanentDelete: {
      soLineSizes: { one: 'sales order line', many: 'sales order lines', then: 'refuse' },
      moLineSizes: { one: 'manufacturing order line', many: 'manufacturing order lines', then: 'refuse' },
      bomLineSizes: { one: 'BOM line', many: 'BOM lines', then: 'refuse' },
      baseSizeBoms: { one: 'BOM as its base size', many: 'BOMs as their base size', then: 'refuse' },
    },
    filters: {
      sizeGroupId: { where: (v) => ({ sizeGroupId: { in: v } }), facets: ['sizeGroupId'] },
    },
    facets: ['sizeGroupId'],
    include: { sizeGroup: { select: { id: true, name: true } } },
  }),
)

/*
 * Workstations from a spreadsheet, as the other masters: check first, then
 * all or nothing. New stations only; one already there is skipped. Ahead of
 * the CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/workstations/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await workstationImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'workstations-with-current-list.xlsx' : 'workstations-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/workstations/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await workstationImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await workstationImport.planImport(rows)
  const summary = {
    rows: plans.length,
    newWorkstations: plans.filter((p) => p.create).length,
    existing: plans.filter((p) => p.plan.workstation === 'existing').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const created = await workstationImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'WorkstationImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} new ${created.length === 1 ? 'workstation' : 'workstations'}.`
      : 'Nothing to import: every workstation is already in the system.',
    data: { summary, created },
  })
})

/*
 * An outside unit has to name the supplier we pay, or its job-work bill can
 * never be totalled. The form for a new one checks it; an edit sends only
 * what changed, so here the change is read together with what is on file:
 * switching a station to an outside unit, or clearing its supplier, is
 * refused unless a supplier is left on it. Ahead of the CRUD.
 */
router.patch('/workstations/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, _res, next) => {
  const body = (req.body ?? {}) as { type?: string; supplierId?: string | null }
  if (!('type' in body) && !('supplierId' in body)) return next()
  const before = await prisma.workstation.findUnique({
    where: { id: req.params.id },
    select: { type: true, supplierId: true },
  })
  if (!before) return next()
  const type = body.type ?? before.type
  const supplierId = 'supplierId' in body ? body.supplierId : before.supplierId
  if (type === 'JOB_WORK' && !supplierId) {
    throw new ZodError([
      { code: 'custom', path: ['supplierId'], message: 'A job-work unit must be linked to the supplier you pay for it' },
    ])
  }
  next()
})

router.use(
  '/workstations',
  crudRouter({
    model: 'workstation',
    module: MODULE,
    entityType: 'Workstation',
    createSchema: createWorkstationSchema,
    updateSchema: updateWorkstationSchema,
    // No two with the same name (ignoring capitals and spaces).
    uniqueFields: ['name'],
    searchFields: ['name', 'code', 'contactPerson', 'department.name', 'supplier.name'],
    sortableFields: ['name', 'code', 'createdAt', 'capacityPerDay'],
    defaultSort: { field: 'code', order: 'asc' },
    include: {
      department: { select: { id: true, name: true } },
      operation: { select: { id: true, name: true } },
      supplier: { select: { id: true, name: true } },
      _count: { select: { routingSteps: true } },
    },
    filters: {
      departmentId: { where: (v) => ({ departmentId: { in: v } }), facets: ['departmentId'] },
      type: { where: (v) => ({ type: { in: v } }), facets: ['type'] },
      supplierId: {
        where: (v) => {
          const ids = v.filter((x) => x !== 'none')
          const or: Record<string, unknown>[] = []
          if (ids.length) or.push({ supplierId: { in: ids } })
          if (v.includes('none')) or.push({ supplierId: null })
          return { OR: or }
        },
        facets: ['supplierId'],
      },
      capacity: {
        where: (v) =>
          v.includes('set') && v.includes('unset')
            ? {}
            : v.includes('set')
              ? { capacityPerDay: { not: null } }
              : { capacityPerDay: null },
        facets: ['capacity'],
      },
      // Whether any routing sends work to it.
      routings: {
        where: (v) =>
          v.includes('used') && v.includes('unused')
            ? {}
            : v.includes('used')
              ? { routingSteps: { some: {} } }
              : { routingSteps: { none: {} } },
        facets: ['routings'],
      },
    },
    facets: ['departmentId', 'type', 'supplierId', 'capacity', 'routings'],
    // The process, when one is named, must be one of the line's department's.
    beforeSave: async (data, before) => {
      const operationId = data.operationId === undefined ? (before?.operationId as string | null | undefined) : (data.operationId as string | null)
      const departmentId = (data.departmentId ?? before?.departmentId) as string | undefined
      if (operationId && departmentId) {
        const op = await prisma.operation.findUnique({ where: { id: operationId }, select: { departmentId: true, name: true } })
        if (!op) throw new AppError('That process is not in the Routing Masters.', 400, 'BAD_PROCESS')
        if (op.departmentId !== departmentId) throw new AppError(`${op.name} is not a process of this line's department. Pick one of its own, or leave it empty.`, 400, 'PROCESS_DEPARTMENT_MISMATCH')
      }
      return { data }
    },
    customFacets: {
      capacity: async (where) => {
        const [set, unset] = await Promise.all([
          prisma.workstation.count({ where: { AND: [where, { capacityPerDay: { not: null } }] } }),
          prisma.workstation.count({ where: { AND: [where, { capacityPerDay: null }] } }),
        ])
        return { set, unset }
      },
      routings: async (where) => {
        const [used, unused] = await Promise.all([
          prisma.workstation.count({ where: { AND: [where, { routingSteps: { some: {} } }] } }),
          prisma.workstation.count({ where: { AND: [where, { routingSteps: { none: {} } }] } }),
        ])
        return { used, unused }
      },
    },
    exportSheet: {
      fileName: 'workstations',
      build: (rows) => workstationImport.workstationWorkbook(rows, false),
    },
  }),
)

/*
 * Agents from a spreadsheet, as customers and suppliers: check first, then
 * all or nothing. New agents only; one already there is skipped. Ahead of
 * the CRUD, whose GET /:id would otherwise take "import-template" for an id.
 */
router.get('/brokers/import-template', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  const buffer = await brokerImport.buildTemplate(withCurrent)
  const name = withCurrent ? 'agents-with-current-list.xlsx' : 'agents-import-template.xlsx'
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
})

router.post('/brokers/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm } = importBody.parse(req.body)
  const rows = await brokerImport.readSheet(Buffer.from(file, 'base64'), fileName)
  const plans = await brokerImport.planImport(rows)
  const summary = {
    rows: plans.length,
    newAgents: plans.filter((p) => p.create).length,
    existing: plans.filter((p) => p.plan.broker === 'existing').length,
    skipped: plans.filter((p) => p.plan.skipped).length,
    problems: plans.filter((p) => p.plan.problems.length > 0).length,
  }
  if (!confirm) {
    return res.json({ success: true, data: { summary, rows: plans.map((p) => p.plan) } })
  }

  const created = await brokerImport.runImport(plans)
  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'BrokerImport',
    entityId: `IMPORT-${Date.now()}`,
    after: { fileName, created },
  })
  res.status(201).json({
    success: true,
    message: created.length
      ? `Imported ${created.length} new ${created.length === 1 ? 'agent' : 'agents'}.`
      : 'Nothing to import: every agent is already in the system.',
    data: { summary, created },
  })
})

router.use(
  '/brokers',
  crudRouter({
    model: 'broker',
    module: MODULE,
    entityType: 'Broker',
    createSchema: createBrokerSchema,
    updateSchema: updateBrokerSchema,
    // No two with the same name (ignoring capitals and spaces), nor the same GSTIN.
    uniqueFields: ['name', 'gstin'],
    searchFields: ['name', 'code', 'phone', 'email', 'city'],
    sortableFields: ['name', 'code', 'brokeragePercent'],
    defaultSort: { field: 'name', order: 'asc' },
    // How many customers each one brings, for the list and its filter.
    include: { _count: { select: { customers: true } } },
    filters: {
      // By the GST state code, not the typed name: the agents on file have the
      // code but were saved before the name was filled in from it.
      stateCode: textFilter('stateCode'),
      city: textFilter('city'),
      brokeragePercent: {
        where: (v) => ({ brokeragePercent: { in: v.map(Number).filter(Number.isFinite) } }),
        facets: ['brokeragePercent'],
      },
      tdsSection: textFilter('tdsSection'),
      // Registered for GST or not: a registered agent bills GST on the commission.
      gst: {
        where: (v) =>
          v.includes('registered') && v.includes('unregistered')
            ? {}
            : v.includes('registered')
              ? { AND: [{ gstin: { not: null } }, { gstin: { not: '' } }] }
              : { OR: [{ gstin: null }, { gstin: '' }] },
        facets: ['gst'],
      },
      // Whether any customer comes through them.
      customers: {
        where: (v) =>
          v.includes('with') && v.includes('without')
            ? {}
            : v.includes('with')
              ? { customers: { some: {} } }
              : { customers: { none: {} } },
        facets: ['customers'],
      },
    },
    facets: ['stateCode', 'city', 'brokeragePercent', 'tdsSection', 'gst', 'customers'],
    customFacets: {
      gst: async (where) => {
        const [registered, unregistered] = await Promise.all([
          prisma.broker.count({ where: { AND: [where, { gstin: { not: null } }, { gstin: { not: '' } }] } }),
          prisma.broker.count({ where: { AND: [where, { OR: [{ gstin: null }, { gstin: '' }] }] } }),
        ])
        return { registered, unregistered }
      },
      customers: async (where) => {
        const [withCustomers, without] = await Promise.all([
          prisma.broker.count({ where: { AND: [where, { customers: { some: {} } }] } }),
          prisma.broker.count({ where: { AND: [where, { customers: { none: {} } }] } }),
        ])
        return { with: withCustomers, without }
      },
    },
    exportSheet: {
      fileName: 'agents',
      build: (rows) => brokerImport.brokerWorkbook(rows, false),
    },
  }),
)

/*
 * Transporters (5 Dec 2026): who brings goods in, picked on Job Work In's
 * Transport and added from there. A receipt keeps the one it names, so one
 * named on any receipt is deactivated rather than deleted.
 */
router.use(
  '/transporters',
  crudRouter({
    model: 'transporter',
    module: MODULE,
    entityType: 'Transporter',
    createSchema: createTransporterSchema,
    updateSchema: updateTransporterSchema,
    // No two with the same name (ignoring capitals and spaces), nor the same GSTIN.
    uniqueFields: ['name', 'gstin'],
    searchFields: ['name', 'code', 'gstin', 'phone', 'contactPerson'],
    sortableFields: ['name', 'code', 'createdAt'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { _count: { select: { customerGrns: true } } },
    permanentDelete: { customerGrns: { one: 'Job Work In receipt', many: 'Job Work In receipts', then: 'refuse' } },
  }),
)

/*
 * Employees (24 Dec 2026): who hands floor pieces over and who counts them in, picked on the floor's send
 * and count-in windows. EMP-001 made up when no code is given; the join date is the day added (HR sets the
 * rest later). Switched off rather than deleted: the hand-overs keep pointing at them.
 */
router.use(
  '/employees',
  crudRouter({
    model: 'employee',
    module: MODULE,
    entityType: 'Employee',
    createSchema: createEmployeeSchema,
    updateSchema: updateEmployeeSchema,
    // No two with the same name (ignoring capitals and spaces): the floor picks them by name.
    uniqueFields: ['name'],
    searchFields: ['name', 'employeeCode', 'phone', 'designation'],
    sortableFields: ['name', 'employeeCode', 'createdAt'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { department: { select: { id: true, name: true } } },
    create: async ({ data }) => {
      const given = typeof data.employeeCode === 'string' && data.employeeCode.trim() ? data.employeeCode.trim().toUpperCase() : null
      for (let attempt = 0; attempt < 5; attempt++) {
        const rows = given ? [] : await prisma.employee.findMany({ where: { employeeCode: { startsWith: 'EMP-' } }, select: { employeeCode: true } })
        const employeeCode = given ?? `EMP-${String(highestCodeNumber(rows.map((r) => r.employeeCode)) + 1).padStart(3, '0')}`
        try {
          const created = await prisma.employee.create({
            data: { ...(data as Prisma.EmployeeUncheckedCreateInput), employeeCode, joinDate: new Date() },
            include: { department: { select: { id: true, name: true } } },
          })
          return { created }
        } catch (err) {
          // Two people saving at the same instant: the loser takes the next number.
          if (!given && (err as { code?: string }).code === 'P2002') continue
          throw err
        }
      }
      throw new Error('Could not make a code for the employee')
    },
  }),
)

/*
 * Salespersons (9 Dec 2026): who takes an order, picked on a sales quotation
 * and order and added from there. The documents keep the name as text, so a
 * salesperson can be deleted without touching them.
 */
router.use(
  '/salespersons',
  crudRouter({
    model: 'salesperson',
    module: MODULE,
    entityType: 'Salesperson',
    createSchema: createSalespersonSchema,
    updateSchema: updateSalespersonSchema,
    // No two with the same name (ignoring capitals and spaces).
    uniqueFields: ['name'],
    searchFields: ['name', 'code', 'phone', 'email'],
    sortableFields: ['name', 'code', 'createdAt'],
    defaultSort: { field: 'name', order: 'asc' },
  }),
)

/*
 * Loss reasons (docs/16 R33, R34): why a roll or pieces were lost, damaged or
 * short, and who bears it — the supplier, a contractor, an outside unit, or us.
 * Picked when a roll is damaged on a lay, a short is settled, or an end-bit is
 * declared waste. Rows that name one keep it, so one in use is switched off,
 * not deleted.
 */
router.use(
  '/loss-reasons',
  crudRouter({
    model: 'lossReason',
    module: MODULE,
    entityType: 'LossReason',
    createSchema: createLossReasonSchema,
    updateSchema: updateLossReasonSchema,
    uniqueFields: ['name'],
    searchFields: ['name'],
    sortableFields: ['sortOrder', 'name', 'createdAt'],
    defaultSort: { field: 'sortOrder', order: 'asc' },
    // One named on a roll's history, a hand-over or a lay stays: switch it off instead.
    permanentDelete: {
      packageMoves: { one: 'roll move', many: 'roll moves', then: 'refuse' },
      handovers: { one: 'hand-over', many: 'hand-overs', then: 'refuse' },
      layRolls: { one: 'roll on a lay', many: 'rolls on lays', then: 'refuse' },
      // Job work inspections (docs/15 Phase 3): pieces rejected or damaged for this reason.
      jobWorkRejects: { one: 'job work inspection rejection', many: 'job work inspection rejections', then: 'refuse' },
      jobWorkDamages: { one: 'job work inspection damage', many: 'job work inspection damages', then: 'refuse' },
      jobWorkReturnDamages: { one: 'job work receipt damage', many: 'job work receipt damages', then: 'refuse' },
      // The floor (docs/16 §4.4): pieces damaged, rejected or short for this reason.
      wipEntries: { one: 'floor entry', many: 'floor entries', then: 'refuse' },
    },
  }),
)

router.use(
  '/charge-types',
  crudRouter({
    model: 'chargeType',
    module: MODULE,
    entityType: 'ChargeType',
    createSchema: createChargeTypeSchema,
    updateSchema: updateChargeTypeSchema,
    // No two with the same name (ignoring capitals and spaces).
    uniqueFields: ['name'],
    searchFields: ['name'],
    sortableFields: ['name', 'defaultGstRate', 'percentOfValue'],
    defaultSort: { field: 'name', order: 'asc' },
    include: { defaultHsnCode: { select: { code: true, description: true, gstRate: true } }, salesHsnCode: { select: { code: true, description: true, gstRate: true } } },
    beforeSave: async (data, before) => {
      const merged = { ...before, ...data }
      if (merged.salesHsnCodeId && merged.salesGstApplicability !== 'NONE') {
        const hsn = await prisma.hsnCode.findUnique({ where: { id: String(merged.salesHsnCodeId) } })
        if (!hsn?.isActive || hsn.priceLimit != null) throw new AppError('Choose an active sales HSN / SAC with a single charge rate.', 400, 'INVALID_CHARGE_HSN')
      }
      if (merged.taxReviewRequired === false) {
        for (const side of ['sales', 'purchase']) {
          const enabled = side === 'sales' ? merged.applyOnSale : merged.applyOnPurchase
          const category = merged[`${side}TaxCategory`]
          if (enabled && category === 'UNSPECIFIED') throw new AppError('Classify zero GST before clearing the review flag.', 400, 'CHARGE_REVIEW_REQUIRED')
        }
      }
      const mode = (data.defaultGstMode ?? before?.defaultGstMode) as string | undefined
      const code = data.defaultHsnCodeId !== undefined ? data.defaultHsnCodeId : before?.defaultHsnCodeId
      if (mode === 'HSN' && merged.purchaseGstApplicability !== 'NONE') {
        if (!code) {
          throw new AppError('Pick an HSN / SAC code for its usual GST, or choose a different way to set it.', 400, 'NO_DEFAULT_HSN')
        }
        const sac = await prisma.hsnCode.findUnique({ where: { id: code as string }, select: { isActive: true, priceLimit: true } })
        if (!sac?.isActive || sac.priceLimit != null) {
          throw new AppError('That HSN / SAC code is no longer in the HSN master. Pick another.', 400, 'INVALID_DEFAULT_HSN')
        }
      }
      // Only HSN keeps the code it starts from; MANUAL and NONE have nothing to remember here.
      return { data: mode === 'HSN' ? data : { ...data, defaultHsnCodeId: null } }
    },
    // Each charge with its default SAC's own rate, so the form can show "SAC 9965 · 18%" without a second lookup.
    afterRead: async (rows) =>
      rows.map((r) => ({ ...r, defaultHsnRate: (r.defaultHsnCode as { gstRate?: unknown } | null)?.gstRate != null ? Number((r.defaultHsnCode as { gstRate: unknown }).gstRate) : null })),
  }),
)

// ─────────────────────────────────────────────────────────────
// Routings — header plus ordered steps, so they need their own handlers
// ─────────────────────────────────────────────────────────────

router.get('/routings', requirePermission(MODULE, 'view'), async (req, res) => {
  /*
   * For one style's BOM (23 Dec 2026, the owner: a routing set on the style
   * should come filled in on its BOM): the style's own active routings, and the
   * shared one it follows (made for its garment type or any style, or chosen
   * on the style) — with `follows` saying which it follows, in the order the
   * rest of the system works it out (trackedRoutings): own, chosen, garment
   * type, any style.
   */
  const forStyle = typeof req.query.forStyle === 'string' ? req.query.forStyle.trim() : ''
  if (forStyle) {
    const style = await prisma.style.findUnique({ where: { id: forStyle }, select: { id: true, category: true } })
    if (!style) throw new AppError('That style does not exist', 404, 'NOT_FOUND')
    const tracked = (await trackedRoutings(prisma, [style])).get(style.id) ?? null
    const rows = await prisma.routing.findMany({
      where: { isActive: true, OR: [{ styleId: style.id }, ...(tracked ? [{ id: tracked.routing.id }] : [])] },
      include: routingInclude,
      orderBy: { code: 'asc' },
    })
    res.json({
      success: true,
      data: rows,
      follows: tracked ? { id: tracked.routing.id, applies: tracked.applies } : null,
      pagination: { page: 1, limit: rows.length, total: rows.length, pages: 1 },
    })
    return
  }
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''

  const where: Prisma.RoutingWhereInput = {}
  const and: Prisma.RoutingWhereInput[] = []
  if (req.query.active === 'true') where.isActive = true
  else if (req.query.active === 'false') where.isActive = false
  if (typeof req.query.styleId === 'string' && req.query.styleId) where.styleId = req.query.styleId
  // STYLE: for one style; CATEGORY: for a category; ANY: for any style.
  if (req.query.applies === 'STYLE') and.push({ styleId: { not: null } })
  else if (req.query.applies === 'CATEGORY') and.push({ styleId: null, category: { not: null } })
  else if (req.query.applies === 'ANY') and.push({ styleId: null, category: null })
  // A garment type's routings (22 Dec 2026): its own, its styles', and those for any style — the ones to copy from first.
  const garment = typeof req.query.garment === 'string' ? req.query.garment.trim() : ''
  if (garment)
    and.push({
      OR: [{ category: { equals: garment, mode: 'insensitive' } }, { style: { category: { equals: garment, mode: 'insensitive' } } }, { styleId: null, category: null }],
    })
  if (q) {
    and.push({
      OR: [
        { name: { contains: q, mode: 'insensitive' } },
        { code: { contains: q, mode: 'insensitive' } },
        { category: { contains: q, mode: 'insensitive' } },
        { style: { name: { contains: q, mode: 'insensitive' } } },
        { style: { code: { contains: q, mode: 'insensitive' } } },
        { fabric: { name: { contains: q, mode: 'insensitive' } } },
        { fabric: { code: { contains: q, mode: 'insensitive' } } },
        // Same-name fabrics differ only by these.
        { fabric: { designNo: { contains: q, mode: 'insensitive' } } },
        { fabric: { color: { contains: q, mode: 'insensitive' } } },
        { id: { equals: q } },
        { steps: { some: { operation: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { code: { contains: q, mode: 'insensitive' } }] } } } },
      ],
    })
  }
  if (and.length) where.AND = and

  const [rows, total] = await Promise.all([
    prisma.routing.findMany({
      where,
      include: routingInclude,
      orderBy: { code: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.routing.count({ where }),
  ])

  res.json({
    success: true,
    data: rows,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

/** The fabrics a routing can be cut from: fabric items with stock records, and what is on hand. */
router.post('/routings/similar', requirePermission(MODULE, 'view'), async (req, res) => {
  const data = routingSimilaritySchema.parse(req.body)
  res.json({ success: true, data: await similarRoutings(prisma, data) })
})

router.get('/routings/fabrics', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await fabricStock(prisma) })
})

/** Which fabrics each style's BOMs use, for the routing form to narrow Style and Fabric by. */
router.get('/routings/bom-fabrics', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await bomFabrics(prisma) })
})

/**
 * Style by style: the routings that serve each style, the one a new order
 * takes, and the orders given each — for the Routings list. Read only.
 */
router.get('/routings/by-style', requirePermission(MODULE, 'view'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25))
  const q = typeof req.query.q === 'string' ? req.query.q : undefined
  const show = typeof req.query.show === 'string' ? req.query.show : undefined
  const { rows, counts, total } = await routingsByStyle(prisma, { q, show, page, limit })
  res.json({ success: true, data: rows, counts, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } })
})

// ─── Routings and style choices, in and out of Excel (2 Dec 2026) ───────
const xlsx = (res: import('express').Response, name: string, buffer: Buffer) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`)
  res.send(buffer)
}
const routingImportBody = z.object({
  fileName: z.string().min(1).max(200),
  file: z.string().min(1, 'Choose a file'),
  confirm: z.boolean().optional(),
  /** For each routing or style already there: Update it, or Skip it. */
  decisions: z.record(z.string().max(300), z.enum(['UPDATE', 'SKIP'])).optional(),
})

router.get('/routings/import-template', requirePermission(MODULE, 'create'), async (_req, res) => {
  xlsx(res, 'routings-import-template.xlsx', await routingImport.buildTemplate())
})

router.get('/routings/export', requirePermission(MODULE, 'view'), async (req, res) => {
  const ids = typeof req.query.ids === 'string' && req.query.ids ? req.query.ids.split(',') : undefined
  xlsx(res, 'routings.xlsx', await routingImport.exportRoutings(ids))
})

router.post('/routings/import', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm, decisions } = routingImportBody.parse(req.body)
  const plans = await routingImport.planImport(await routingImport.readSheet(Buffer.from(file, 'base64'), fileName))
  const count = (s: string) => plans.filter((p) => p.status === s).length
  const summary = { routings: plans.length, new: count('NEW'), update: count('UPDATE'), skipped: count('SAME'), problems: count('ERROR') }
  // As every sheet import answers: a row per routing (its first sheet row), "No change" ones marked skipped.
  if (!confirm) return res.json({ success: true, data: { summary, rows: plans.map((p) => ({ ...routingImport.shown(p), row: p.rows[0], skipped: p.status === 'SAME' })) } })
  const done = await routingImport.runImport(plans, decisions ?? {}, req.user!.id)
  await writeAuditLog(req, { module: MODULE, action: 'CREATE', entityType: 'RoutingImport', entityId: `IMPORT-${Date.now()}`, after: { fileName, ...done } })
  const parts = [
    done.made.length ? `${done.made.length} new` : null,
    done.updated.length ? `${done.updated.length} updated` : null,
    done.skipped.length ? `${done.skipped.length} skipped` : null,
  ].filter(Boolean)
  res.status(201).json({ success: true, message: parts.length ? `Routings: ${parts.join(', ')}.` : 'Nothing to change: every routing is already as the sheet says.', data: done })
})

router.get('/routings/style-template', requirePermission(MODULE, 'view'), async (req, res) => {
  const withCurrent = req.query.withCurrent === 'true'
  xlsx(res, withCurrent ? 'style-routings.xlsx' : 'style-routings-template.xlsx', await routingImport.mappingWorkbook(withCurrent))
})

router.post('/routings/style-import', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { fileName, file, confirm, decisions } = routingImportBody.parse(req.body)
  const plans = await routingImport.planMapping(await routingImport.readMappingSheet(Buffer.from(file, 'base64'), fileName))
  const count = (s: string) => plans.filter((p) => p.status === s).length
  const summary = { rows: plans.length, new: count('NEW'), change: count('CHANGE') + count('CLEAR'), skipped: count('SAME'), problems: count('ERROR') }
  if (!confirm) return res.json({ success: true, data: { summary, rows: plans.map((p) => ({ ...routingImport.shownMapping(p), skipped: p.status === 'SAME' })) } })
  const done = await routingImport.runMapping(plans, decisions ?? {})
  for (const p of done.changed) {
    await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'Style', entityId: p.styleId!, before: { code: p.style, assignedRouting: p.from }, after: { code: p.style, assignedRouting: p.to } })
  }
  const n = done.changed.length
  res.status(201).json({
    success: true,
    message: n || done.skipped.length ? `${n} ${n === 1 ? 'style' : 'styles'} updated${done.skipped.length ? `, ${done.skipped.length} skipped` : ''}.` : 'Nothing to change: every style already follows what the sheet says.',
    data: { changed: n, skipped: done.skipped },
  })
})

router.get('/routings/deleted', requirePermission(MODULE, 'view'), async (_req, res) => {
  res.json({ success: true, data: await deletedRoutings(prisma) })
})

/** A style's orders one by one, each with where it is on its own route — for the style's routing page. */
router.get('/style-orders/:styleId', requirePermission(MODULE, 'view'), async (req, res) => {
  res.json({ success: true, data: await styleOrderStages(prisma, req.params.styleId) })
})

router.get('/routings/:id', requirePermission(MODULE, 'view'), async (req, res) => {
  const row = await prisma.routing.findUnique({ where: { id: req.params.id }, include: routingInclude })
  if (!row) throw new AppError('Routing not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: row })
})

const ROUTING_TX = { timeout: 20_000, maxWait: 10_000 }

/** Brings a deleted routing back as it was, from its copy in the audit log. */
router.post('/routings/deleted/:auditId/restore', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { routing, message } = await prisma.$transaction((tx) => restoreRouting(tx, req.params.auditId, req.user!.id), ROUTING_TX)
  res.status(201).json({ success: true, message, data: routing })
})

router.post('/routings', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const data = createRoutingSchema.parse(req.body)
  const { routing, message, reused } = await prisma.$transaction((tx) => createRouting(tx, data, req.user!.id), ROUTING_TX)

  if (!reused) await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'Routing',
    entityId: routing.id,
    after: routing,
  })

  res.status(201).json({ success: true, message, data: routing })
})

router.patch('/routings/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = updateRoutingSchema.parse(req.body)
  const { before, routing, message } = await prisma.$transaction((tx) => updateRouting(tx, req.params.id, data, req.user!.id), ROUTING_TX)

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'Routing',
    entityId: routing.id,
    before,
    after: routing,
  })

  res.json({ success: true, message, data: routing })
})

/**
 * Deletes a routing for good, when no order or BOM uses it. One that is used
 * is stopped instead (PATCH isActive: false), which the list offers beside it.
 */
router.delete('/routings/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  // Delete for good is an Admin's or Super Admin's (3 Dec 2026); anyone may stop using one.
  if (!req.user?.superAdmin && !isAdmin(req.user)) {
    throw new AppError('Only an Admin or Super Admin can delete a routing for good. Stop using it instead.', 403, 'ADMIN_ONLY')
  }
  const { before, message } = await prisma.$transaction((tx) => deleteRouting(tx, req.params.id), ROUTING_TX)

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'Routing',
    entityId: before.id,
    before,
  })

  res.json({ success: true, message })
})

// ─────────────────────────────────────────────────────────────
// Company — single record, so it gets read + update only
// ─────────────────────────────────────────────────────────────

router.get('/company', requirePermission(MODULE, 'view'), async (_req, res) => {
  const company = await prisma.company.findFirst({
    include: { brands: true, warehouses: true, departments: true },
  })
  if (!company) throw new AppError('Company profile not set up yet', 404, 'NOT_FOUND')
  res.json({ success: true, data: company })
})

router.patch('/company/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const data = updateCompanySchema.parse(req.body)

  const before = await prisma.company.findUnique({ where: { id: req.params.id } })
  if (!before) throw new AppError('Company not found', 404, 'NOT_FOUND')

  const updated = await prisma.company.update({ where: { id: req.params.id }, data })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'Company',
    entityId: updated.id,
    before,
    after: updated,
  })

  res.json({ success: true, data: updated })
})

// ─────────────────────────────────────────────────────────────
// BOM — header, component lines and their per-size overrides are written
// together, and every write recomputes line costs and the header roll-up.
// ─────────────────────────────────────────────────────────────

const bomInclude = {
  copiedFrom: { select: { id: true, version: true, color: true, style: { select: { code: true, name: true } } } },
  // A BOM has no brand of its own: it is its style's (Style.brandId), shown
  // beside the style wherever the BOM is.
  style: {
    select: {
      id: true,
      code: true,
      name: true,
      brandType: true,
      sizeGroupId: true,
      colors: true,
      // Its garment type: a BOM to copy from is offered first among the same garment's (22 Dec 2026).
      category: true,
      // In sampling or production: a sample's BOM is marked (16 Dec 2026, part 2).
      stage: true,
      brand: { select: { id: true, name: true } },
    },
  },
  baseSize: { select: { id: true, code: true, label: true } },
  approvedBy: { select: { id: true, name: true } },
  pricedBy: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  updatedBy: { select: { id: true, name: true } },
  costLines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      department: { select: { id: true, code: true, name: true } },
      // Job work (30 Dec 2026): the process sent out and who does it.
      operation: { select: { id: true, name: true } },
      supplier: { select: { id: true, code: true, name: true } },
    },
  },
  routing: {
    select: {
      id: true,
      code: true,
      name: true,
      steps: {
        orderBy: { sequence: 'asc' as const },
        select: {
          id: true,
          sequence: true,
          smv: true,
          ratePerPiece: true,
          isQcStep: true,
          operation: { select: { id: true, name: true, code: true } },
          department: { select: { id: true, name: true } },
          // Who is paid the step's rate — an in-house line, or a job worker.
          workstation: { select: { id: true, name: true, type: true } },
        },
      },
    },
  },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      componentItem: {
        // With its design and colour: several fabric items share a name.
        // Its parent (a colour variant's): copying a BOM matches a fabric to the new style's colours by it (22 Dec 2026).
        select: { id: true, code: true, name: true, standardRate: true, uom: true, parentItemId: true, category: { include: { parent: true } }, ...ITEM_SHADE },
      },
      department: { select: { id: true, code: true, name: true } },
      sizes: {
        orderBy: { size: { sequence: 'asc' as const } },
        include: { size: { select: { id: true, code: true, label: true, sequence: true } } },
      },
    },
  },
  // Each colour's cost and own price, on a BOM whose lines differ by colour (21 Dec 2026).
  colourCosts: { include: { pricedBy: { select: { id: true, name: true } } } },
}

/** An item named in a message: "Cotton Twill (Design No: 1164 · Colour: Navy)", as same-name fabrics differ only by those. */
const itemNamed = (i: { name: string; designNo?: string | null; color?: string | null; styleId?: string | null }) => {
  const shade = itemShadeText(i)
  return shade ? `${i.name} (${shade})` : i.name
}

// 'style': by style code, then colour, newest first — a style's BOMs together, as the list shows them.
const BOM_SORT_FIELDS = ['createdAt', 'version', 'color', 'totalCost', 'status', 'style']

// priceFromMargin: services/bom.service.ts (shared with each colour's price).

/** The other way round, for a price typed straight in. */
const marginFromPrice = (cost: number, price: number) => round(((price - cost) / price) * 100, 2)

/** The rows as they are stored, turned back into what a save would send. */
const storedCostRows = (
  rows: Array<{
    kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'
    name: string
    departmentId: string | null
    basis: 'PER_PIECE' | 'PERCENT'
    value: unknown
    operationId?: string | null
    supplierId?: string | null
    completeOutsource?: boolean
  }>,
): IncomingCostLine[] =>
  rows.map((r) => ({
    kind: r.kind,
    name: r.name,
    departmentId: r.departmentId,
    basis: r.basis,
    value: Number(r.value),
    operationId: r.operationId ?? null,
    supplierId: r.supplierId ?? null,
    completeOutsource: r.completeOutsource ?? false,
  }))

/**
 * A BOM's lines with their colours shaped (21 Dec 2026): each among the BOM's
 * own colours, in the BOM's spelling, once; every colour ticked is saved as a
 * common line. Refused: a colour the BOM is not for, and one material (item,
 * part and process) on two lines for the same colour. Two common lines of one
 * item stay allowed, as they always were.
 */
async function shapeLineColours<L extends { componentItemId: string; component?: string | null; departmentId?: string | null; colors?: string[] }>(
  lines: L[],
  colours: string[],
): Promise<L[]> {
  const shaped = lines.map((l) => {
    const { colors, unknown } = lineColoursFor(l.colors, colours)
    if (unknown.length) {
      throw new AppError(
        `${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not among this BOM's colours (${colours.join(', ') || 'none'}). Pick each line's colours from the BOM's.`,
        400,
        'BOM_LINE_COLOUR_UNKNOWN',
      )
    }
    return { ...l, colors }
  })
  const part = (l: L) => `${l.componentItemId}|${(l.component ?? '').trim().toLowerCase()}|${l.departmentId || ''}`
  for (let i = 0; i < shaped.length; i++) {
    for (let j = i + 1; j < shaped.length; j++) {
      const a = shaped[i]
      const b = shaped[j]
      if (!a.colors?.length && !b.colors?.length) continue
      if (part(a) !== part(b) || !coloursOverlap(a, b)) continue
      const item = await prisma.item.findUnique({ where: { id: a.componentItemId }, select: { code: true } })
      const ac = a.colors ?? []
      const bc = b.colors ?? []
      const shared = !ac.length ? bc : !bc.length ? ac : ac.filter((c) => bc.includes(c))
      throw new AppError(
        `${item?.code ?? 'One material'} is on the BOM twice for ${shared.join(', ')}. Keep one line for each colour, or give the second line its own part (Body, Collar…).`,
        400,
        'BOM_LINE_COLOUR_TWICE',
      )
    }
  }
  return shaped
}

/**
 * A fabric of another colour on a colour's line (21 Dec 2026), not marked a
 * contrast: refused, naming the line, so no colour is planned or cut from the
 * wrong fabric. Trims of another colour (white buttons on navy) are allowed.
 */
async function refuseWrongColourFabric(lines: Array<{ componentItemId: string; colors?: string[]; contrast?: boolean }>, colours: string[]) {
  const ids = [...new Set(lines.filter((l) => l.colors?.length).map((l) => l.componentItemId))]
  if (!ids.length) return
  const items = new Map(
    (await prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, color: true, category: { select: { name: true, parent: { select: { name: true } } } } } })).map((i) => [i.id, i]),
  )
  const fabric = lines.filter((l) => isFabricCategory(items.get(l.componentItemId)?.category))
  const wrong = wrongColourLines(fabric, (l) => items.get(l.componentItemId), colours)[0]
  if (wrong) {
    const code = items.get(wrong.line.componentItemId)?.code ?? 'That fabric'
    throw new AppError(
      `${wrong.colours.join(', ')}'s line has ${code}, which is ${wrong.itemColour}. Pick ${wrong.colours.join(' and ')}'s own fabric, or mark the line a contrast if it is on purpose.`,
      400,
      'BOM_LINE_WRONG_COLOUR',
    )
  }
}

/** A colour-wise BOM's cost rows, ready to write with it; none for a BOM whose lines are all common. */
function colourCostsFor(
  priced: Array<{ totalCost: number; colors: string[] }>,
  colours: string[],
  costRows: IncomingCostLine[],
  kept: Parameters<typeof colourCostRows>[2] = [],
) {
  const { header, byColour } = materialByColour(priced, colours)
  return { header, rows: colourCostRows(byColour, costRows, kept) }
}

async function assertCostDepartmentsExist(rows: IncomingCostLine[] | undefined) {
  const ids = [
    ...new Set((rows ?? []).map((r) => r.departmentId).filter((d): d is string => Boolean(d))),
  ]
  if (ids.length === 0) return
  const found = await prisma.department.count({ where: { id: { in: ids } } })
  if (found !== ids.length) {
    throw new AppError('One of those departments no longer exists', 400, 'INVALID_DEPARTMENT')
  }
}

/**
 * The costing rows as they are saved (30 Dec 2026, the owner: a Job Work row names the process and a job worker who
 * does job work for us). A process row takes its process's name and department, so the cost sheet and the routing
 * read it as before; the complete outsource row is every process, so it has neither. A job worker must be a
 * supplier marked Job worker — unless already on this BOM (or the one it is copied from), so a BOM whose job worker
 * was un-marked later still saves. Rows typed before, with a name and no process, save as they are.
 */
async function shapeCostRows(rows: IncomingCostLine[] | undefined, keptSuppliers: Set<string>): Promise<IncomingCostLine[] | undefined> {
  if (!rows) return rows
  await assertCostDepartmentsExist(rows)
  const jobWork = rows.filter((r) => r.kind === 'JOB_WORK')
  const opIds = [...new Set(jobWork.filter((r) => !r.completeOutsource).map((r) => r.operationId).filter((id): id is string => Boolean(id)))]
  const ops = opIds.length ? await prisma.operation.findMany({ where: { id: { in: opIds } }, select: { id: true, name: true, departmentId: true } }) : []
  if (ops.length !== opIds.length) {
    throw new AppError('One of those processes no longer exists. Pick it again from Masters → Processes.', 400, 'INVALID_OPERATION')
  }
  const supplierIds = [...new Set(jobWork.map((r) => r.supplierId).filter((id): id is string => Boolean(id)))]
  const suppliers = supplierIds.length
    ? await prisma.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true, isJobWorker: true, isActive: true } })
    : []
  if (suppliers.length !== supplierIds.length) throw new AppError('One of those job workers no longer exists.', 400, 'INVALID_SUPPLIER')
  // One already on the BOM is kept, even if since un-marked or switched off; a new pick must be an active job worker.
  const switchedOff = suppliers.filter((x) => !x.isActive && !keptSuppliers.has(x.id))
  if (switchedOff.length > 0) {
    throw new AppError(
      `${switchedOff.map((x) => x.name).join(', ')} ${switchedOff.length === 1 ? 'is' : 'are'} switched off in Masters → Suppliers. Pick another job worker.`,
      400,
      'BOM_JOB_WORKER_INACTIVE',
    )
  }
  const notJobWorkers = suppliers.filter((x) => !x.isJobWorker && !keptSuppliers.has(x.id))
  if (notJobWorkers.length > 0) {
    const named = notJobWorkers.map((x) => x.name).join(', ')
    throw new AppError(
      `${named} ${notJobWorkers.length === 1 ? 'is' : 'are'} not marked as a job worker. Tick "Job worker" on the supplier in Masters → Suppliers, or pick another.`,
      400,
      'BOM_NOT_JOB_WORKER',
    )
  }
  const opById = new Map(ops.map((o) => [o.id, o]))
  return rows.map((r) => {
    if (r.kind !== 'JOB_WORK') return r
    if (r.completeOutsource) return { ...r, name: 'Complete outsource', departmentId: null, operationId: null }
    const op = r.operationId ? opById.get(r.operationId) : undefined
    // The department sent (a routing step's, when filled from a route) is kept; else the process's own.
    return op ? { ...r, name: op.name, departmentId: r.departmentId || op.departmentId } : r
  })
}

/** The job workers already on a BOM's costing rows: kept when it is saved again (shapeCostRows). */
const jobWorkersOn = (rows: Array<{ supplierId?: string | null }> | undefined) =>
  new Set((rows ?? []).map((r) => r.supplierId).filter((id): id is string => Boolean(id)))

/**
 * Costing and pricing are for the people with "See costs & margins" (Role
 * access, 12 Dec 2026). Everyone else still sees the materials, but not
 * labour, overhead, cost per piece, margin or price — left out of the answer,
 * not merely hidden on the screen.
 */
/**
 * The sample round a BOM is the record of (16 Dec 2026, part 2): a round
 * released from it keeps it as it was, so a change is made on a new version.
 * Null when no released round was made from it.
 */
async function sampleRecordOf(bomId: string) {
  return prisma.sampleMaterial.findFirst({
    // Once handed over (the style in production) Masters may change it as any draft (review, 16 Dec 2026).
    where: { bomId, round: { state: { not: 'DRAFT' } }, bom: { style: { stage: 'DEVELOPMENT' } } },
    select: { round: { select: { revision: true, request: { select: { number: true } } } } },
  })
}
/** Each BOM with `sampleRecord`: whether a released sample round was made from it. */
async function withSampleRecord<T extends { id: string }>(boms: T[]): Promise<Array<T & { sampleRecord: boolean }>> {
  const ids = boms.map((b) => b.id)
  const kept = ids.length
    ? await prisma.sampleMaterial.findMany({
        where: { bomId: { in: ids }, round: { state: { not: 'DRAFT' } }, bom: { style: { stage: 'DEVELOPMENT' } } },
        select: { bomId: true },
        distinct: ['bomId'],
      })
    : []
  const set = new Set(kept.map((k) => k.bomId))
  return boms.map((b) => ({ ...b, sampleRecord: set.has(b.id) }))
}

function forViewer<T extends object>(req: AuthRequest, bom: T): T {
  if (maySeeCosts(req.user)) return bom
  const {
    labourCost: _labour,
    jobWorkCost: _jobWork,
    overheadCost: _overhead,
    costPerPiece: _cost,
    marginPercent: _margin,
    sellingPrice: _price,
    pricedById: _pricedById,
    pricedBy: _pricedBy,
    pricedAt: _pricedAt,
    costLines: _costLines,
    colourCosts,
    ...rest
  } = bom as T & Record<string, unknown>
  // Each colour's material stays, as the BOM's own material does; its cost and price go, as the BOM's do.
  return (
    Array.isArray(colourCosts)
      ? { ...rest, colourCosts: (colourCosts as Array<{ colour: string; materialCost: unknown }>).map((c) => ({ colour: c.colour, materialCost: c.materialCost, costPerPiece: null, marginPercent: null, sellingPrice: null })) }
      : rest
  ) as T
}

/** Only someone who may approve BOMs, and may see costs, writes the costing. */
function assertMayCost(req: AuthRequest, costLines: unknown) {
  if (costLines !== undefined && !(userCan(req.user, MODULE, 'approve') && maySeeCosts(req.user))) {
    throw new AppError(
      'Only someone who can approve BOMs and see costs & margins can enter labour and overhead costs.',
      403,
      'BOM_COSTING_FORBIDDEN',
    )
  }
}

type RateWarning = {
  itemId: string
  code: string
  name: string
  designNo?: string | null
  color?: string | null
  styleId?: string | null
}

/**
 * Saving with a rate missing is allowed — a BOM is often costed before anyone
 * has quoted a price. Saying so is not optional though, because a total that
 * quietly leaves a component out looks exactly like a total that is right.
 *
 * The components are named rather than counted: "3 have no rate" sends
 * somebody hunting down twelve lines to work out which three.
 */
const rateWarning = (warnings: RateWarning[]): string => {
  const names = warnings.map(itemNamed).join(', ')
  const subject =
    warnings.length === 1 ? 'One component has' : `${warnings.length} components have`
  const them = warnings.length === 1 ? 'it' : 'them'
  return `Saved. ${subject} no rate yet — ${names}. The total leaves ${them} out until a rate is set.`
}

/**
 * A BOM is built from things still in use.
 *
 * A new BOM needs an active style, and any component not already on the BOM
 * has to be an active item: a deactivated style and a deactivated item both
 * used to be accepted, and approved. Components already on a BOM are left
 * alone, so a draft whose item was retired later can still be opened and the
 * item replaced.
 */
async function assertActiveForBom(
  styleId: string,
  lines: IncomingBomLine[] | undefined,
  alreadyOn: Set<string>,
  isNew: boolean,
): Promise<void> {
  if (isNew) {
    const style = await prisma.style.findUnique({
      where: { id: styleId },
      select: { code: true, isActive: true },
    })
    if (style && !style.isActive) {
      throw new AppError(
        `${style.code} is deactivated, so no new BOM can be made for it. Reactivate the style first.`,
        400,
        'BOM_STYLE_INACTIVE',
      )
    }
  }
  const added = [...new Set((lines ?? []).map((l) => l.componentItemId))].filter((id) => !alreadyOn.has(id))
  if (added.length === 0) return
  const retired = await prisma.item.findMany({
    where: { id: { in: added }, isActive: false },
    select: { name: true, ...ITEM_SHADE },
  })
  if (retired.length > 0) {
    throw new AppError(
      `${retired.map(itemNamed).join(', ')} ${retired.length === 1 ? 'is' : 'are'} deactivated, so ${retired.length === 1 ? 'it' : 'they'} cannot go on a BOM.`,
      400,
      'BOM_COMPONENT_INACTIVE',
    )
  }
  // A component is issued from stock, so it is one colour and size, never their parent.
  await assertNoVariantParents(prisma, added)
}

/**
 * Checks the things a foreign key cannot: that the colour, the routing and the
 * sizes named on the lines all belong to the same style as the BOM. Postgres
 * would accept a trouser routing on a shirt BOM quite happily, and nobody would
 * find out until the floor did.
 *
 * `colour.required` is set when a BOM is being made: every new BOM for a style
 * that has colours must say which one. Edits leave it off, so a BOM made before
 * colour was recorded can still be corrected instead of being locked out.
 */
async function assertBomRefsExist(
  styleId: string,
  routingId: string | null | undefined,
  lines: IncomingBomLine[] | undefined,
  baseSizeId: string | null | undefined,
  colour?: { value: string | null | undefined; required: boolean },
): Promise<{ code: string }> {
  const style = await prisma.style.findUnique({
    where: { id: styleId },
    select: { id: true, code: true, sizeGroupId: true, colors: true, stage: true },
  })
  if (!style) throw new AppError('That style no longer exists', 400, 'INVALID_STYLE')
  // A style still in sampling may have DRAFT BOMs: they are its sample's
  // materials (16 Dec 2026, part 2). Approving one waits for the handover.

  if (colour) {
    const value = colour.value?.trim() || null
    const offered = style.colors.join(', ')
    if (style.colors.length > 0) {
      if (!value && colour.required) {
        throw new AppError(
          `${style.code} comes in ${offered}. Pick the colour this BOM is for — each colour has its own BOM.`,
          400,
          'BOM_COLOUR_REQUIRED',
        )
      }
      if (value && !style.colors.includes(value)) {
        throw new AppError(
          `${style.code} does not come in ${value}. Pick one of ${offered}, or add the colour on the style first.`,
          400,
          'BOM_COLOUR_NOT_ON_STYLE',
        )
      }
    } else if (value) {
      throw new AppError(
        `${style.code} has no colours listed yet, so a BOM cannot be made for ${value}. Add the colour on the style first.`,
        400,
        'BOM_COLOUR_NOT_ON_STYLE',
      )
    }
  }

  const departmentIds = [
    ...new Set((lines ?? []).map((l) => l.departmentId).filter((d): d is string => Boolean(d))),
  ]
  if (departmentIds.length > 0) {
    const found = await prisma.department.findMany({
      where: { id: { in: departmentIds } },
      select: { id: true },
    })
    if (found.length !== departmentIds.length) {
      throw new AppError('One of those departments no longer exists', 400, 'INVALID_DEPARTMENT')
    }
  }

  if (routingId) {
    const routing = await prisma.routing.findUnique({
      where: { id: routingId },
      select: { id: true, styleId: true },
    })
    if (!routing) throw new AppError('That routing no longer exists', 400, 'INVALID_ROUTING')
    // Made for this style, or shared (a garment type's, or any style's) — the kinds a style follows (23 Dec 2026).
    if (routing.styleId && routing.styleId !== styleId) {
      throw new AppError(
        `That routing is for a different style. Pick one made for ${style.code} or a shared one, or leave it blank.`,
        400,
        'BOM_ROUTING_STYLE_MISMATCH',
      )
    }
  }

  const sizeIds = [
    ...new Set([
      ...(lines ?? []).flatMap((l) => (l.sizes ?? []).map((s) => s.sizeId)),
      ...(baseSizeId ? [baseSizeId] : []),
    ]),
  ]
  if (sizeIds.length === 0) return { code: style.code }

  if (!style.sizeGroupId) {
    throw new AppError(
      `${style.code} has no size run yet, so quantities cannot be set per size. Add one on the style first.`,
      400,
      'BOM_NO_SIZE_GROUP',
    )
  }

  const sizes = await prisma.size.findMany({
    where: { id: { in: sizeIds } },
    select: { id: true, code: true, sizeGroupId: true },
  })
  if (sizes.length !== sizeIds.length) {
    throw new AppError('One of those sizes no longer exists', 400, 'INVALID_SIZE')
  }

  const stray = sizes.find((s) => s.sizeGroupId !== style.sizeGroupId)
  if (stray) {
    throw new AppError(
      `Size ${stray.code} is not in the size run for ${style.code}. Check the size run on the style.`,
      400,
      'BOM_SIZE_NOT_IN_GROUP',
    )
  }

  return { code: style.code }
}

/**
 * The BOM list's dropdowns: every style, colour, brand and component item the
 * BOMs on show carry, and priced or not, each with how many BOMs it would
 * leave given the search, the status and the other dropdowns.
 */
router.get('/bom/facets', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const query = req.query as Record<string, unknown>
  const pick = {
    id: true,
    styleId: true,
    color: true,
    colors: true,
    sellingPrice: true,
    style: { select: { code: true, name: true, brand: { select: { id: true, name: true } } } },
    lines: { select: { componentItemId: true, componentItem: { select: { code: true, name: true, ...ITEM_SHADE } } } },
  } as const
  type Row = Awaited<ReturnType<typeof prisma.bOM.findMany<{ select: typeof pick }>>>[number]
  const tally = async (facet: BomFacet, keys: (r: Row) => Array<{ value: string; label: string }>) => {
    const rows = await prisma.bOM.findMany({ where: bomListWhere(query, facet), select: pick })
    const by = new Map<string, { value: string; label: string; count: number }>()
    for (const r of rows) {
      for (const k of new Map(keys(r).map((x) => [x.value, x])).values()) {
        const cur = by.get(k.value) ?? { ...k, count: 0 }
        cur.count += 1
        by.set(k.value, cur)
      }
    }
    return [...by.values()].sort((a, b) => a.label.localeCompare(b.label))
  }
  const [styles, colours, brands, items, priced] = await Promise.all([
    tally('styles', (r) => [{ value: r.styleId, label: `${r.style.code} — ${r.style.name}` }]),
    tally('colours', (r) => {
      const cols = r.colors.length ? r.colors : r.color ? [r.color] : []
      return cols.length ? cols.map((c) => ({ value: c, label: c })) : [{ value: 'none', label: 'Colour not set' }]
    }),
    tally('brands', (r) => (r.style.brand ? [{ value: r.style.brand.id, label: r.style.brand.name }] : [])),
    // Same-name fabrics told apart by their design and colour, which the menu's search finds too.
    tally('items', (r) =>
      r.lines.map((l) => {
        const shade = itemShadeText(l.componentItem)
        return { value: l.componentItemId, label: `${l.componentItem.code} — ${l.componentItem.name}${shade ? ` · ${shade}` : ''}` }
      }),
    ),
    tally('priced', (r) => [r.sellingPrice != null ? { value: 'yes', label: 'Priced' } : { value: 'no', label: 'Not priced yet' }]),
  ])
  res.json({ success: true, data: { styles, colours, brands, items, priced } })
})

router.get('/bom', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25))

  const sortField = typeof req.query.sort === 'string' ? req.query.sort : 'createdAt'
  if (!BOM_SORT_FIELDS.includes(sortField)) {
    throw new AppError(
      `Cannot sort by '${sortField}'. Allowed: ${BOM_SORT_FIELDS.join(', ')}`,
      400,
      'INVALID_SORT',
    )
  }
  const sortOrder = req.query.order === 'asc' ? 'asc' : 'desc'

  const where = bomListWhere(req.query as Record<string, unknown>)

  const [rows, total] = await Promise.all([
    prisma.bOM.findMany({
      where,
      include: bomInclude,
      orderBy:
        sortField === 'style'
          ? [{ style: { code: sortOrder } }, { color: 'asc' }, { createdAt: 'desc' }]
          : { [sortField]: sortOrder },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.bOM.count({ where }),
  ])

  res.json({
    success: true,
    data: (await withSampleRecord(rows)).map((row) => forViewer(req, row)),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  })
})

const similaritySchema = z.object({
  styleId: z.string().optional(), color: z.string().nullable().optional(), excludeId: z.string().optional(),
  // Every colour ticked on the new BOM (21 Dec 2026): a style BOM is the same target when it covers any of them.
  colors: z.array(z.string()).max(BOM_COLOURS_MAX).optional(),
  lines: z.array(z.object({ componentItemId: z.string().min(1), departmentId: z.string().nullable().optional(),
    component: z.string().nullable().optional(), qtyPerUnit: z.number().finite().min(0),
    wastagePercent: z.number().finite().min(0).max(100).optional(), unitCost: z.number().finite().min(0).nullable(),
    sizes: z.array(z.object({ sizeId: z.string(), qtyPerUnit: z.number().finite().min(0) })).optional(),
    colors: z.array(z.string()).max(BOM_COLOURS_MAX).optional(),
    // A colour-wise material has a line a colour: four of them on a 61-colour BOM is already past 200.
  })).max(2000),
})
router.post('/bom/similar', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const input = similaritySchema.parse(req.body)
  const ids = [...new Set(input.lines.map(l => l.componentItemId))]
  // Indexed component lookup ranks candidates before loading their full rows.
  const overlap = ids.length ? await prisma.$queryRaw<Array<{ bomId: string }>>`
    SELECT "bomId" FROM bom_lines WHERE "componentItemId" = ANY(${ids}::text[])
    GROUP BY "bomId" ORDER BY COUNT(DISTINCT "componentItemId") DESC, "bomId" LIMIT 80` : []
  // The colours asked about: every one ticked, else the one given. A retired (obsolete) BOM is never offered.
  const wanted = (input.colors?.length ? input.colors : input.color ? [input.color] : []).filter((c) => c.trim())
  const sameStyle = input.styleId ? await prisma.bOM.findMany({ where: { styleId: input.styleId, status: { not: 'OBSOLETE' }, ...(wanted.length ? bomForAnyColour(wanted) : { color: null }) }, select: { id: true }, take: 40, orderBy: { createdAt: 'desc' } }) : []
  const candidates = await prisma.bOM.findMany({ where: { id: { in: [...new Set([...overlap.map(r => r.bomId), ...sameStyle.map(r => r.id)])], not: input.excludeId }, status: { not: 'OBSOLETE' } }, include: bomInclude })
  const results = candidates.map(bom => {
    const lines: BomComparableLine[] = bom.lines.map(l => ({ componentItemId: l.componentItemId, departmentId: l.departmentId, component: l.component,
      qtyPerUnit: Number(l.qtyPerUnit), wastagePercent: Number(l.wastagePercent), unitCost: l.unitCost == null ? null : Number(l.unitCost),
      sizes: l.sizes.map(s => ({ sizeId: s.sizeId, qtyPerUnit: Number(s.qtyPerUnit) })), colors: l.colors }))
    const comparison = compareBomLines(input.lines, lines)
    const covers = bomColoursOf(bom).map((c) => c.toLowerCase())
    const sameTarget = bom.styleId === input.styleId && (wanted.length ? wanted.some((c) => covers.includes(c.trim().toLowerCase())) : !covers.length)
    return { bom: forViewer(req, bom), comparison, kind: comparison.exact ? sameTarget ? 'EXACT' : 'IDENTICAL_COMPONENTS' : comparison.similar ? 'SIMILAR' : 'SAME_TARGET', sameTarget }
  }).filter(r => r.comparison.similar || r.sameTarget)
    .sort((a,b) => Number(b.comparison.exact) - Number(a.comparison.exact) || b.comparison.score - a.comparison.score || Number(b.sameTarget) - Number(a.sameTarget))
  res.json({ success: true, data: results.slice(0, 6), candidateLimit: 80 })
})

/**
 * GET /masters/bom/item-guide?itemIds=a,b — under each item on a BOM's line (22 Dec 2026, the owner's review):
 * how much is in stock, by the reorder rule (good stock in the stores that issue), and the rate it was last
 * bought at, from the latest purchase order sent — the rate only for someone who may see costs. Read only.
 */
router.get('/bom/item-guide', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const ids = [...new Set(String(req.query.itemIds ?? '').split(',').map((x) => x.trim()).filter(Boolean))].slice(0, 300)
  if (!ids.length) return res.json({ success: true, data: {} })
  const stock = await prisma.$queryRaw<Array<{ itemId: string; onHand: number }>>`
    SELECT s."itemId", COALESCE(SUM(s."inQty" - s."outQty"), 0)::float8 AS "onHand"
    FROM ld_erp.stock_ledger s
    WHERE s."itemId" = ANY(${ids}) AND s.ownership = 'OWNED' AND s.grade = 'A' AND s."warehouseId" IN (${OFFERING_STORE_IDS})
    GROUP BY s."itemId"`
  const rates = maySeeCosts(req.user!)
    ? await prisma.$queryRaw<Array<{ itemId: string; rate: number; at: Date; po: string }>>`
        SELECT DISTINCT ON (l."itemId") l."itemId", l."unitRate"::float8 AS rate, p."poDate" AS at, p."poNumber" AS po
        FROM ld_erp.purchase_order_lines l
        JOIN ld_erp.purchase_orders p ON p.id = l."poId"
        WHERE l."itemId" = ANY(${ids}) AND p.status IN ('SENT', 'PARTIALLY_RECEIVED', 'COMPLETED') AND l."unitRate" > 0
        ORDER BY l."itemId", p."poDate" DESC, p."createdAt" DESC`
    : []
  const data: Record<string, { onHand: number; lastRate: number | null; lastAt: Date | null; lastPo: string | null }> = {}
  for (const id of ids) data[id] = { onHand: 0, lastRate: null, lastAt: null, lastPo: null }
  for (const r of stock) data[r.itemId].onHand = Math.round(r.onHand * 1000) / 1000
  for (const r of rates) Object.assign(data[r.itemId], { lastRate: r.rate, lastAt: r.at, lastPo: r.po })
  res.json({ success: true, data })
})

router.get('/bom/:id', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const bom = await prisma.bOM.findUnique({ where: { id: req.params.id }, include: bomInclude })
  if (!bom) throw new AppError('BOM not found', 404, 'NOT_FOUND')
  res.json({ success: true, data: forViewer(req, (await withSampleRecord([bom]))[0]) })
})

/**
 * A BOM's version history (the owner, 16 Dec 2026: "bom version history
 * should get saved, who updated what and when"): its own change log, read
 * from the audit trail (bomHistory.service), and the other versions of this
 * style and colour, newest first, so the two can be read side by side —
 * which version this is among, and what happened on this one.
 */
router.get('/bom/:id/history', requirePermission(MODULE, 'view'), async (req: AuthRequest, res) => {
  const bom = await prisma.bOM.findUnique({ where: { id: req.params.id }, select: { id: true, styleId: true, color: true, colors: true } })
  if (!bom) throw new AppError('BOM not found', 404, 'NOT_FOUND')

  const colours = bomColoursOf(bom)
  const siblings = await prisma.bOM.findMany({
    where: { styleId: bom.styleId, ...(colours.length ? bomForAnyColour(colours) : { color: null }) },
    select: {
      id: true,
      version: true,
      color: true,
      colors: true,
      status: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } },
      approvedBy: { select: { id: true, name: true } },
      approvedAt: true,
    },
    orderBy: { createdAt: 'desc' },
  })

  res.json({
    success: true,
    data: {
      versions: siblings.map((s) => ({ ...s, isThis: s.id === bom.id })),
      history: await bomHistory(prisma, bom.id),
    },
  })
})

router.post('/bom', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { lines, costLines: costLinesSent, styleId, color, colors, version, notes, isActive, copiedFromId, routingId, baseSizeId } =
    createBomSchema.parse(req.body)
  const source = copiedFromId ? await prisma.bOM.findUnique({ where: { id: copiedFromId }, include: bomInclude }) : null
  if (copiedFromId && !source) throw new AppError('Source BOM not found', 404, 'NOT_FOUND')
  assertMayCost(req, costLinesSent)
  // Left out, the source's; sent as null, none: a new version saved in one call may clear them (LD-547).
  let copyBaseSize = baseSizeId !== undefined ? baseSizeId : (source?.baseSizeId ?? null)
  const copyRouting = routingId !== undefined ? routingId : (source?.styleId === styleId ? source.routingId : null)
  if (source && source.styleId !== styleId) {
    const target = await prisma.style.findUnique({ where: { id: styleId }, select: { sizeGroupId: true } })
    const sourceSizes = new Map(source.lines.flatMap(l => l.sizes.map(s => [s.sizeId, s.size.code] as const)))
    if (source.baseSize) sourceSizes.set(source.baseSize.id, source.baseSize.code)
    const targetSizes = target?.sizeGroupId ? await prisma.size.findMany({ where: { sizeGroupId: target.sizeGroupId } }) : []
    const mapSize = (id: string) => {
      if (targetSizes.some(s => s.id === id)) return id
      const matched = targetSizes.find(s => s.code === sourceSizes.get(id))
      if (!matched) throw new AppError(`The target style has no matching size for ${sourceSizes.get(id) ?? id}. Choose a compatible size run before copying.`, 400, 'BOM_COPY_SIZE_MISMATCH')
      return matched.id
    }
    if (copyBaseSize) copyBaseSize = mapSize(copyBaseSize)
    for (const line of lines) if (line.sizes) line.sizes = line.sizes.map(s => ({ ...s, sizeId: mapSize(s.sizeId) }))
  }

  // Every colour ticked (8 Dec 2026: one BOM for all of them), else the one colour given; the first is BOM.color.
  const colours = bomColoursOf({ color, colors })
  const colour = colours[0] ?? null
  const style = await assertBomRefsExist(styleId, copyRouting, lines, copyBaseSize, {
    value: colour,
    required: true,
  })
  if (colours.length > 1) {
    const offered = (await prisma.style.findUnique({ where: { id: styleId }, select: { colors: true } }))?.colors ?? []
    for (const c of colours.slice(1)) {
      if (!offered.includes(c)) {
        throw new AppError(`${style.code} does not come in ${c}. Pick from ${offered.join(', ')}, or add the colour on the style first.`, 400, 'BOM_COLOUR_NOT_ON_STYLE')
      }
    }
  }
  const costLines = await shapeCostRows(costLinesSent, jobWorkersOn(source?.costLines))
  await assertActiveForBom(styleId, lines, new Set(), true)

  let useVersion = version ?? '1.0'
  const typedVersion = version !== undefined

  // Each line's colours among the BOM's (21 Dec 2026); a colour-wise BOM is costed colour by colour.
  const shapedLines = await shapeLineColours(lines, colours)
  await refuseWrongColourFabric(shapedLines, colours)
  const { priced, warnings } = await priceBomLines(prisma, shapedLines)
  const costRows = costLines ?? (source ? storedCostRows(source.costLines) : [])
  const byColour = colourCostsFor(priced, colours, costRows)
  const totalCost = byColour.header
  const costing = costBom(totalCost, costRows)

  let created
  try {
    created = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${styleId + ':' + (colour ?? '')}, 0))`
      // The versions of every BOM for any of its colours: a BOM for White and Navy follows White's and Navy's.
      const taken = await tx.bOM.findMany({ where: { styleId, ...(colours.length ? bomForAnyColour(colours) : { color: null }) }, select: { version: true } })
      const versions = new Set(taken.map(b => b.version))
      if (!version && versions.size) {
        const numeric = [...versions].map(v => /^(\d+)\.(\d+)$/.exec(v)).filter((v): v is RegExpExecArray => v !== null)
        const major = Math.max(1, ...numeric.map(v => Number(v[1])))
        let minor = Math.max(-1, ...numeric.filter(v => Number(v[1]) === major).map(v => Number(v[2]))) + 1
        useVersion = `${major}.${minor}`
        while (versions.has(useVersion)) useVersion = `${major}.${++minor}`
      }
      if (versions.has(useVersion)) throw versionClash(style.code, colour, useVersion, typedVersion)
      return tx.bOM.create({
      data: {
        styleId,
        copiedFromId: source?.id ?? null,
        status: 'DRAFT',
        ...(source?.marginPercent != null ? { marginPercent: source.marginPercent, sellingPrice: priceFromMargin(costing.costPerPiece, Number(source.marginPercent)) } : {}),
        color: colour,
        colors: colours,
        version: useVersion,
        routingId: copyRouting,
        baseSizeId: copyBaseSize,
        notes: notes ?? null,
        isActive: isActive ?? true,
        createdById: req.user!.id,
        updatedById: req.user!.id,
        totalCost,
        labourCost: costing.labourCost,
        jobWorkCost: costing.jobWorkCost,
        overheadCost: costing.overheadCost,
        costPerPiece: costing.costPerPiece,
        lines: { create: priced.map(toLineCreate) },
        ...(costing.rows.length > 0 ? { costLines: { create: costing.rows } } : {}),
        ...(byColour.rows.length > 0 ? { colourCosts: { create: byColour.rows } } : {}),
      },
      include: bomInclude,
      })
    })
  } catch (err) {
    rethrowVersionClash(err, style.code, colour, useVersion, typedVersion)
  }

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'BOM',
    entityId: created!.id,
    after: created,
  })

  res.status(201).json({
    success: true,
    ...(warnings.length > 0 ? { message: rateWarning(warnings) } : {}),
    data: forViewer(req, (await withSampleRecord([created!]))[0]),
  })
})

router.patch('/bom/:id', requirePermission(MODULE, 'edit'), async (req: AuthRequest, res) => {
  const { lines: linesSent, costLines: costLinesSent, version, notes, isActive, routingId, baseSizeId, colors } =
    updateBomSchema.parse(req.body)
  assertMayCost(req, costLinesSent)
  let costLines: IncomingCostLine[] | undefined = costLinesSent

  const before = await prisma.bOM.findUnique({ where: { id: req.params.id }, include: bomInclude })
  if (!before) throw new AppError('BOM not found', 404, 'NOT_FOUND')

  /*
   * A draft's colours can change (21 Dec 2026, the owner): every colour it is
   * for, the first first, as on a new BOM. Only a real change counts — the
   * same colours in any case or order is none.
   */
  const beforeColours = bomColoursOf(before)
  const nextColours = colors !== undefined ? bomColoursOf({ colors }) : beforeColours
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => c.toLowerCase() === b[i].toLowerCase())
  const changesColours = colors !== undefined && !sameList(nextColours, beforeColours)
  // Colours changed with no lines sent: the lines it has are shaped against the new colours and saved again.
  const lines =
    linesSent ??
    (changesColours
      ? before.lines.map((l) => ({
          componentItemId: l.componentItemId,
          component: l.component,
          departmentId: l.departmentId,
          qtyPerUnit: Number(l.qtyPerUnit),
          wastagePercent: Number(l.wastagePercent),
          unitCost: l.unitCost == null ? null : Number(l.unitCost),
          notes: l.notes,
          sortOrder: l.sortOrder,
          sizes: l.sizes.map((s) => ({ sizeId: s.sizeId, qtyPerUnit: Number(s.qtyPerUnit) })),
          colors: l.colors,
          materialGroup: l.materialGroup,
          contrast: l.contrast,
          stageOperationId: l.stageOperationId,
          mustIssue: l.mustIssue,
        }))
      : undefined)

  // An approved BOM is what running orders are costed against, so it is
  // frozen whole (12 Dec 2026, the owner): components, labour and overhead,
  // routing, base size, version and notes. A change is made on a new version,
  // copied from it. The price has its own route and stays open. Deactivating
  // is still allowed, because that is how a master is made obsolete.
  const changesNotes = notes !== undefined && (notes ?? '').trim() !== (before.notes ?? '').trim()
  const changesCosting =
    lines !== undefined ||
    costLines !== undefined ||
    routingId !== undefined ||
    baseSizeId !== undefined ||
    version !== undefined ||
    changesColours
  const changesContent = changesCosting || changesNotes
  if (before.status === 'DRAFT' && changesCosting) {
    const kept = await sampleRecordOf(before.id)
    if (kept)
      throw new AppError(
        `This BOM is the record of sample ${kept.round.request.number} round ${kept.round.revision}. Save your change as a new version.`,
        409,
        'BOM_SAMPLE_RECORD',
      )
  }
  if (before.status !== 'DRAFT' && changesContent) {
    throw new AppError(
      before.status === 'OBSOLETE'
        ? 'This BOM is obsolete, so it is kept as it was. Restore it as a new version to change it.'
        : 'This BOM is approved and orders may be costed against it, so it is frozen. Make the change on a new version (Edit makes one), then approve that.',
      409,
      'BOM_NOT_DRAFT',
    )
  }

  const nextRoutingId = routingId !== undefined ? routingId : before.routingId
  const nextBaseSizeId = baseSizeId !== undefined ? baseSizeId : before.baseSizeId
  if (changesCosting) {
    await assertBomRefsExist(before.styleId, nextRoutingId, lines, nextBaseSizeId)
    costLines = await shapeCostRows(costLines, jobWorkersOn(before.costLines))
    await assertActiveForBom(
      before.styleId,
      lines,
      new Set(before.lines.map((l) => l.componentItemId)),
      false,
    )
  }
  // A draft's new colours: each on the style (one it already had may stay, even if since taken off the
  // style), at least one when the style has colours, and none another BOM of this version already covers.
  if (changesColours) {
    const offered = before.style.colors ?? []
    if (offered.length && nextColours.length === 0) {
      throw new AppError(`${before.style.code} comes in ${offered.join(', ')}. Keep at least one colour on this BOM.`, 400, 'BOM_COLOUR_REQUIRED')
    }
    for (const c of nextColours) {
      const had = beforeColours.some((b) => b.toLowerCase() === c.toLowerCase())
      if (!had && !offered.includes(c)) {
        throw new AppError(`${before.style.code} does not come in ${c}. Pick from ${offered.join(', ')}, or add the colour on the style first.`, 400, 'BOM_COLOUR_NOT_ON_STYLE')
      }
    }
  }
  // A draft renamed to a version its colours already have, or given colours another BOM of its version covers.
  if ((version !== undefined && version !== before.version) || changesColours) {
    await assertVersionFree(prisma, before.styleId, nextColours, version ?? before.version, before.style.code, before.id)
  }

  // Lines are replaced wholesale rather than diffed: the header total must stay
  // consistent with its lines, and both must move in one transaction.
  let warnings: RateWarning[] = []

  const updated = await prisma.$transaction(async (tx) => {
    // Collected rather than pre-typed from the existing row, so the costs are
    // only sent when something actually recomputed them.
    const costs: {
      totalCost?: number
      labourCost?: number
      jobWorkCost?: number
      overheadCost?: number
      costPerPiece?: number
      sellingPrice?: number
    } = {}
    let material = Number(before.totalCost ?? 0)
    const bomColours = nextColours
    // The lines the colour costs are worked out from: the new ones, else those it has.
    let costedLines: Array<{ totalCost: number; colors: string[] }> = before.lines.map((l) => ({ totalCost: Number(l.totalCost ?? 0), colors: l.colors }))

    if (lines) {
      // Each line's colours among the BOM's (21 Dec 2026); a colour-wise BOM's header is its first colour's.
      const shaped = await shapeLineColours(lines, bomColours)
      await refuseWrongColourFabric(shaped, bomColours)
      const repriced = await priceBomLines(prisma, shaped)
      costedLines = repriced.priced
      material = materialByColour(repriced.priced, bomColours).header
      costs.totalCost = material
      warnings = repriced.warnings

      await tx.bOMLine.deleteMany({ where: { bomId: before.id } })
      // Written one at a time on purpose: createMany cannot write the nested
      // size rows, and it fails silently rather than loudly — the lines save
      // and every size quietly disappears.
      for (const line of repriced.priced) {
        await tx.bOMLine.create({ data: { ...toLineCreate(line), bomId: before.id } })
      }
    }

    // New materials move the cost even when nobody touched the costing rows: a
    // percentage overhead is a share of the material. So the rows it already
    // has are worked out again, unless new ones were sent.
    if (lines || costLines) {
      const costRows = costLines ?? storedCostRows(before.costLines)
      const costing = costBom(material, costRows)
      await tx.bOMCostLine.deleteMany({ where: { bomId: before.id } })
      if (costing.rows.length > 0) {
        await tx.bOMCostLine.createMany({
          data: costing.rows.map((r) => ({ ...r, bomId: before.id })),
        })
      }
      // Each colour's cost again, keeping a colour's own margin; none once its lines are all common.
      const { rows: colourRows } = colourCostsFor(costedLines, bomColours, costRows, before.colourCosts)
      await tx.bomColourCost.deleteMany({ where: { bomId: before.id } })
      if (colourRows.length > 0) await tx.bomColourCost.createMany({ data: colourRows.map((r) => ({ ...r, bomId: before.id })) })
      costs.labourCost = costing.labourCost
      costs.jobWorkCost = costing.jobWorkCost
      costs.overheadCost = costing.overheadCost
      costs.costPerPiece = costing.costPerPiece
      // A draft's price follows its margin, because the margin is what was
      // chosen. Once approved the cost cannot move, so neither does this.
      if (before.marginPercent !== null && costing.costPerPiece > 0) {
        costs.sellingPrice = priceFromMargin(costing.costPerPiece, Number(before.marginPercent))
      }
    }

    return tx.bOM.update({
      where: { id: before.id },
      data: {
        ...(version !== undefined ? { version } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(isActive !== undefined ? { isActive } : {}),
        ...(routingId !== undefined ? { routingId: routingId ?? null } : {}),
        ...(baseSizeId !== undefined ? { baseSizeId: baseSizeId ?? null } : {}),
        // The first colour is its colour, as on a new BOM.
        ...(changesColours ? { color: nextColours[0] ?? null, colors: nextColours } : {}),
        ...costs,
        updatedById: req.user!.id,
      },
      include: bomInclude,
    })
  }).catch((err) => rethrowVersionClash(err, before.style.code, nextColours[0] ?? null, version ?? before.version, true))

  await writeAuditLog(req, {
    module: MODULE,
    action: 'UPDATE',
    entityType: 'BOM',
    entityId: updated.id,
    before,
    after: updated,
  })

  res.json({
    success: true,
    ...(warnings.length > 0 ? { message: rateWarning(warnings) } : {}),
    data: forViewer(req, (await withSampleRecord([updated]))[0]),
  })
})

/**
 * Approving is what makes a BOM the one an order is costed against. Only one
 * per style and colour holds that place, so approving a new version retires the
 * old one of the same colour in the same transaction — otherwise two approved
 * versions sit side by side with nothing choosing between them.
 *
 * Per colour, not per style: approving the white shirt's BOM must leave the
 * dusty blue one alone. Each colour is its own costing.
 *
 * No self-approval bar here, unlike a requisition. Business rule 7 scopes that
 * to documents that need a second person; a BOM is a master, and in a mill this
 * size the person who typed it is often the only one who can judge it.
 */
router.patch(
  '/bom/:id/approve',
  requirePermission(MODULE, 'approve'),
  async (req: AuthRequest, res) => {
    const before = await prisma.bOM.findUnique({
      where: { id: req.params.id },
      include: bomInclude,
    })
    if (!before) throw new AppError('BOM not found', 404, 'NOT_FOUND')

    if (before.status === 'APPROVED') {
      throw new AppError('This BOM is already approved.', 409, 'BOM_ALREADY_APPROVED')
    }
    if (before.status === 'OBSOLETE') {
      throw new AppError(
        'This BOM is obsolete. Restore it as a new version to use it again.',
        409,
        'BOM_OBSOLETE',
      )
    }
    if (before.lines.length === 0) {
      throw new AppError('Add at least one component before approving this BOM.', 409, 'BOM_EMPTY')
    }

    // Orders are costed against an approved BOM, so it may not rest on a style
    // or a component that has been retired.
    const retired = await prisma.item.findMany({
      where: { id: { in: before.lines.map((l) => l.componentItemId) }, isActive: false },
      select: { name: true, ...ITEM_SHADE },
    })
    const styleNow = await prisma.style.findUnique({
      where: { id: before.styleId },
      select: { isActive: true, code: true, stage: true },
    })
    if (styleNow?.stage === 'DEVELOPMENT') throw bomNotYetApprovable(styleNow.code)
    if (styleNow && !styleNow.isActive) {
      throw new AppError(
        `${styleNow.code} is deactivated, so a BOM for it cannot be approved.`,
        409,
        'BOM_STYLE_INACTIVE',
      )
    }
    if (retired.length > 0) {
      throw new AppError(
        `${retired.map(itemNamed).join(', ')} ${retired.length === 1 ? 'is' : 'are'} deactivated. Replace ${retired.length === 1 ? 'it' : 'them'} on the BOM before approving.`,
        409,
        'BOM_COMPONENT_INACTIVE',
      )
    }

    // A rate of zero prints as confidently as a real one, so an approval is
    // refused rather than freezing a total that quietly leaves components out.
    const rateless = before.lines.filter((l) => l.unitCost === null || Number(l.unitCost) === 0)
    if (rateless.length > 0) {
      const names = rateless.map((l) => itemNamed(l.componentItem)).join(', ')
      throw new AppError(
        `${rateless.length} component${rateless.length === 1 ? ' has' : 's have'} no rate yet — ${names}. Type a rate on the line, or use Use from Item, before approving.`,
        409,
        'BOM_NO_RATE',
      )
    }

    // A component with no department or process approves (26 Dec 2026, the
    // owner: both are optional). The review only mentions it; the order's
    // Materials step suggests who asks the store for it, and can change it.

    // A BOM whose lines differ by colour (21 Dec 2026, the owner): every colour needs its fabric — a
    // common fabric line or one of its own — or that colour would be cut from nothing it names.
    if (bomByColour(before.lines)) {
      const withoutFabric = bomColoursOf(before).filter(
        (c) => !linesForColour(before.lines, c).some((l) => isFabricCategory(l.componentItem.category)),
      )
      if (withoutFabric.length > 0) {
        throw new AppError(
          // The third way out (owner, 2 Jan 2027, a fabric that does not come in those colours): a BOM for fewer colours.
          `${withoutFabric.join(', ')} ${withoutFabric.length === 1 ? 'has' : 'have'} no fabric line. Add the fabric for ${withoutFabric.length === 1 ? 'it' : 'them'} (Split by colour on the fabric line), make a fabric line common, or untick ${withoutFabric.length === 1 ? 'it' : 'them'} under Colours on this BOM if this BOM is not for ${withoutFabric.length === 1 ? 'that colour' : 'those colours'}, before approving.`,
          409,
          'BOM_COLOUR_NO_FABRIC',
        )
      }
      // A colour on another colour's fabric, not marked a contrast (a draft saved before this rule).
      const wrong = wrongColourLines(before.lines.filter((l) => isFabricCategory(l.componentItem.category)), (l) => l.componentItem, bomColoursOf(before))[0]
      if (wrong) {
        throw new AppError(
          `${wrong.colours.join(', ')}'s line has ${wrong.line.componentItem.code}, which is ${wrong.itemColour}. Give ${wrong.colours.join(' and ')} its own fabric, or mark the line a contrast, before approving.`,
          409,
          'BOM_LINE_WRONG_COLOUR',
        )
      }
    }

    // One approved BOM per style and colour (12 Dec 2026, the owner). This BOM
    // takes its colours from every other approved BOM of the style: one left
    // with no colour is obsolete; one with colours left stays approved for
    // those, split ("v1.0 stays approved for Navy and Sky Blue"). BOMs made
    // before colour was recorded form their own group, as before.
    const mine = bomColoursOf(before)
    const ck = (c: string) => c.trim().toLowerCase()
    const mineKeys = new Set(mine.map(ck))
    const madeObsolete: Array<{ id: string; version: string; colours: string[] }> = []
    const split: Array<{ id: string; version: string; was: string[]; left: string[] }> = []
    const after = await prisma.$transaction(async (tx) => {
      const others = await tx.bOM.findMany({
        where: { styleId: before.styleId, status: 'APPROVED', id: { not: before.id } },
        select: { id: true, color: true, colors: true, version: true },
      })
      for (const o of others) {
        const theirs = bomColoursOf(o)
        if (mine.length === 0) {
          if (bomColourless(o)) {
            await tx.bOM.update({ where: { id: o.id }, data: { status: 'OBSOLETE', updatedById: req.user!.id } })
            madeObsolete.push({ id: o.id, version: o.version, colours: [] })
          }
          continue
        }
        if (!theirs.some((c) => mineKeys.has(ck(c)))) continue
        const left = theirs.filter((c) => !mineKeys.has(ck(c)))
        if (left.length === 0) {
          await tx.bOM.update({ where: { id: o.id }, data: { status: 'OBSOLETE', updatedById: req.user!.id } })
          madeObsolete.push({ id: o.id, version: o.version, colours: theirs })
          continue
        }
        // Its first colour is what its name and number go by: kept if it stays,
        // else the first colour left that no other BOM has at this version.
        let primary = o.color && left.some((c) => ck(c) === ck(o.color!)) ? left.find((c) => ck(c) === ck(o.color!))! : null
        if (!primary) {
          for (const c of left) {
            const clash = await tx.bOM.findFirst({ where: { styleId: before.styleId, color: c, version: o.version, id: { not: o.id } }, select: { id: true } })
            if (!clash) {
              primary = c
              break
            }
          }
        }
        if (!primary) {
          throw new AppError(
            `v${o.version} is also approved for ${left.join(', ')}, and another BOM already has version ${o.version} for ${left.length === 1 ? 'that colour' : 'those colours'}. Copy v${o.version} to a new version for ${left.join(', ')} first, then approve this one.`,
            409,
            'BOM_SPLIT_CLASH',
          )
        }
        await tx.bOM.update({ where: { id: o.id }, data: { color: primary, colors: [primary, ...left.filter((c) => c !== primary)], updatedById: req.user!.id } })
        split.push({ id: o.id, version: o.version, was: theirs, left: [primary, ...left.filter((c) => c !== primary)] })
      }
      return tx.bOM.update({
        where: { id: before.id },
        data: { status: 'APPROVED', approvedById: req.user!.id, approvedAt: new Date(), updatedById: req.user!.id },
        include: bomInclude,
      })
    })

    // What happened to the others, on their own records too.
    for (const o of madeObsolete) {
      await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'BOM', entityId: o.id, before: { status: 'APPROVED' }, after: { status: 'OBSOLETE', replacedBy: after.id } })
    }
    for (const o of split) {
      await writeAuditLog(req, { module: MODULE, action: 'UPDATE', entityType: 'BOM', entityId: o.id, before: { colors: o.was }, after: { colors: o.left, gaveUpTo: after.id } })
    }

    await writeAuditLog(req, {
      module: MODULE,
      action: 'APPROVE',
      entityType: 'BOM',
      entityId: after.id,
      before,
      after,
    })

    res.json({
      success: true,
      message: [
        mine.length
          ? `${after.style.code} v${after.version} is now the approved BOM for ${mine.join(', ')}.`
          : `${bomColoursName(after.style.code, after)} v${after.version} is now the approved BOM.`,
        ...madeObsolete.map((o) => `v${o.version}${o.colours.length ? ` (${o.colours.join(', ')})` : ''} is obsolete now.`),
        ...split.map((o) => `v${o.version} stays approved for ${o.left.join(', ')}.`),
      ].join(' '),
      data: forViewer(req, after),
    })
  },
)

/**
 * The price is the one part of a BOM that stays open after approval. The cost
 * is a fact about how the garment is made, and approval freezes it; the price
 * is a commercial call that moves with each buyer. Every change is audited, so
 * the history of a style's price is in the log.
 *
 * Takes a margin, which works the price out, or a price typed straight in,
 * which works the margin back. A price below cost is allowed — a loss leader
 * is a decision somebody may make — but not one below half the cost, which is
 * a typing mistake far more often than a strategy.
 */
router.patch(
  '/bom/:id/price',
  requirePermission(MODULE, 'approve'),
  async (req: AuthRequest, res) => {
    // One price for every colour (a margin or a price), or a price for each colour (21 Dec 2026).
    const byColour =
      req.body && typeof req.body === 'object' && 'byColour' in (req.body as object) ? bomColourPriceSchema.parse(req.body).byColour : null
    const one = byColour ? null : bomPriceSchema.parse(req.body)
    // Pricing works from the cost, so it is for those who may see it.
    if (!maySeeCosts(req.user)) {
      throw new AppError('Pricing a BOM needs "See costs & margins" in Role access.', 403, 'BOM_COSTING_FORBIDDEN')
    }

    const before = await prisma.bOM.findUnique({
      where: { id: req.params.id },
      include: bomInclude,
    })
    if (!before) throw new AppError('BOM not found', 404, 'NOT_FOUND')

    if (before.status === 'OBSOLETE') {
      throw new AppError(
        'This BOM is obsolete, so it is no longer priced. Price the BOM in use, or restore this one as a new version.',
        409,
        'BOM_OBSOLETE',
      )
    }

    const cost = Number(before.costPerPiece ?? 0)
    if (cost <= 0) {
      throw new AppError(
        'This BOM has no cost yet. Enter its materials and costing first, then set the price.',
        409,
        'BOM_NO_COST',
      )
    }

    /** A margin or a typed price against a cost: the price and its margin, refused below half the cost. */
    const priceAt = (c: number, given: { marginPercent?: number; sellingPrice?: number }, who = '') => {
      const price = given.sellingPrice !== undefined ? round(given.sellingPrice, 2) : priceFromMargin(c, given.marginPercent!)
      const margin = given.sellingPrice !== undefined ? marginFromPrice(c, price) : round(given.marginPercent!, 2)
      if (price < c / 2) {
        throw new AppError(
          `${who}₹${price.toLocaleString('en-IN')} is less than half the cost of ₹${c.toLocaleString('en-IN')} a piece. Check the price.`,
          400,
          'BOM_PRICE_TOO_LOW',
        )
      }
      return { price, margin }
    }
    const k = (c: string) => c.trim().toLowerCase()
    const by = { pricedById: req.user!.id, pricedAt: new Date() }

    let after
    let message: string
    if (byColour) {
      // Price by colour: a colour-wise BOM's every colour, each its own price from its own cost.
      const rows = before.colourCosts
      if (!rows.length) {
        throw new AppError('This BOM has the same materials for every colour, so it has one price. Price it for all colours.', 409, 'BOM_ONE_PRICE')
      }
      const given = new Map<string, (typeof byColour)[number]>()
      for (const g of byColour) {
        if (!rows.some((r) => k(r.colour) === k(g.colour))) {
          throw new AppError(`${g.colour} is not one of this BOM's colours (${rows.map((r) => r.colour).join(', ')}).`, 400, 'BOM_PRICE_COLOUR')
        }
        if (given.has(k(g.colour))) throw new AppError(`${g.colour} is priced twice. Give each colour one price.`, 400, 'BOM_PRICE_COLOUR')
        given.set(k(g.colour), g)
      }
      const missing = rows.filter((r) => !given.has(k(r.colour))).map((r) => r.colour)
      if (missing.length) {
        throw new AppError(`Price every colour: ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no price yet.`, 400, 'BOM_PRICE_COLOUR_MISSING')
      }
      const priced = rows.map((r) => ({ id: r.id, colour: r.colour, ...priceAt(Number(r.costPerPiece ?? 0), given.get(k(r.colour))!, `${r.colour}: `) }))
      // The header keeps its first colour's price, as it keeps its first colour's cost.
      const first = priced.find((p) => k(p.colour) === k(bomColoursOf(before)[0] ?? '')) ?? priced[0]
      after = await prisma.$transaction(async (tx) => {
        for (const p of priced) await tx.bomColourCost.update({ where: { id: p.id }, data: { marginPercent: p.margin, sellingPrice: p.price, ...by } })
        return tx.bOM.update({
          where: { id: before.id },
          data: { marginPercent: first.margin, sellingPrice: first.price, ...by, updatedById: req.user!.id },
          include: bomInclude,
        })
      })
      message = `${after.style.code} v${after.version} is priced by colour: ${priced.map((p) => `${p.colour} ₹${p.price.toLocaleString('en-IN')}`).join(', ')}.`
    } else {
      // One price for every colour: any colour's own price goes, so they all sell at this one.
      const { price, margin } = priceAt(cost, one!)
      after = await prisma.$transaction(async (tx) => {
        if (before.colourCosts.some((c) => c.sellingPrice != null)) {
          await tx.bomColourCost.updateMany({ where: { bomId: before.id }, data: { marginPercent: null, sellingPrice: null, pricedById: null, pricedAt: null } })
        }
        return tx.bOM.update({
          where: { id: before.id },
          data: { marginPercent: margin, sellingPrice: price, ...by, updatedById: req.user!.id },
          include: bomInclude,
        })
      })
      message = `${bomColoursName(after.style.code, after)} is priced at ₹${price.toLocaleString('en-IN')} a piece, a ${margin}% margin${before.colourCosts.length ? ', for every colour' : ''}.`
    }

    await writeAuditLog(req, {
      module: MODULE,
      action: 'UPDATE',
      entityType: 'BOM',
      entityId: after.id,
      before,
      after,
    })

    res.json({ success: true, message, data: after })
  },
)

/**
 * A new version always starts as a copy of an old one. Without this, changing
 * an approved costing would mean re-typing a dozen component lines, and what
 * would happen instead is that somebody edits the approved one.
 *
 * It is also how a new colour's BOM is made. The buttons, labels, thread and
 * packing carry over from the white shirt to the dusty blue one; only the
 * fabric line needs changing, so nobody types the other eleven again.
 *
 * Rates are copied, not re-read from the item master: a copy is a starting
 * point, not a re-quote.
 */
router.post('/bom/:id/copy', requirePermission(MODULE, 'create'), async (req: AuthRequest, res) => {
  const { version, color } = copyBomSchema.parse(req.body)

  const source = await prisma.bOM.findUnique({ where: { id: req.params.id }, include: bomInclude })
  if (!source) throw new AppError('BOM not found', 404, 'NOT_FOUND')

  // The same colour unless another is given, and the same version when only the
  // colour changes — White v1.0 copied to Dusty Blue is naturally Dusty Blue v1.0.
  const targetColour = color !== undefined ? color?.trim() || null : source.color
  const targetVersion = version ?? source.version

  if (targetColour === source.color && targetVersion === source.version) {
    throw new AppError(
      'A copy needs a new version or a different colour, otherwise it is the same BOM twice.',
      400,
      'BOM_COPY_UNCHANGED',
    )
  }

  // The copy is a new BOM, so a style with colours must have one named. This is
  // also the way a BOM made before colour was recorded gets its colours.
  await assertBomRefsExist(source.styleId, null, undefined, null, {
    value: targetColour,
    required: true,
  })
  await assertVersionFree(prisma, source.styleId, targetColour === source.color ? bomColoursOf(source) : targetColour, targetVersion, source.style.code)

  // A new version keeps each line's colours, and each colour's cost and price (21 Dec 2026). A copy to
  // another colour takes the first colour's lines — its common ones and its own — as that colour's, all
  // common: the figures on the source's header are that first colour's, so they stay right for the copy.
  const sameColours = targetColour === source.color
  const copiedLines = sameColours ? source.lines : linesForColour(source.lines, source.color)

  let created
  try {
    created = await prisma.bOM.create({
      data: {
        styleId: source.styleId,
        color: targetColour,
        // A new version keeps every colour of the one copied; a copy to another colour is for that colour.
        colors: targetColour === source.color ? bomColoursOf(source) : targetColour ? [targetColour] : [],
        version: targetVersion,
        routingId: source.routingId,
        baseSizeId: source.baseSizeId,
        notes: source.notes,
        isActive: true,
        status: 'DRAFT',
        copiedFromId: source.id,
        createdById: req.user!.id,
        updatedById: req.user!.id,
        totalCost: source.totalCost,
        labourCost: source.labourCost,
        jobWorkCost: source.jobWorkCost,
        // The costing and the margin come across too, so a new colour starts
        // priced; changing its fabric then moves the price with its margin.
        // Who set the price does not: nobody has priced the copy yet.
        overheadCost: source.overheadCost,
        costPerPiece: source.costPerPiece,
        marginPercent: source.marginPercent,
        sellingPrice: source.sellingPrice,
        ...(source.costLines.length > 0
          ? {
              costLines: {
                create: source.costLines.map((c) => ({
                  kind: c.kind,
                  name: c.name,
                  departmentId: c.departmentId,
                  basis: c.basis,
                  value: c.value,
                  amount: c.amount,
                  sortOrder: c.sortOrder,
                  operationId: c.operationId,
                  supplierId: c.supplierId,
                  completeOutsource: c.completeOutsource,
                })),
              },
            }
          : {}),
        ...(sameColours && source.colourCosts.length > 0
          ? {
              colourCosts: {
                create: source.colourCosts.map((c) => ({
                  colour: c.colour,
                  materialCost: c.materialCost,
                  costPerPiece: c.costPerPiece,
                  marginPercent: c.marginPercent,
                  sellingPrice: c.sellingPrice,
                })),
              },
            }
          : {}),
        lines: {
          create: copiedLines.map((l) => ({
            componentItemId: l.componentItemId,
            component: l.component,
            departmentId: l.departmentId,
            qtyPerUnit: l.qtyPerUnit,
            wastagePercent: l.wastagePercent,
            effectiveQty: l.effectiveQty,
            unitCost: l.unitCost,
            totalCost: l.totalCost,
            notes: l.notes,
            sortOrder: l.sortOrder,
            colors: sameColours ? l.colors : [],
            materialGroup: l.materialGroup,
            contrast: sameColours ? l.contrast : false,
            stageOperationId: l.stageOperationId,
            mustIssue: l.mustIssue,
            ...(l.sizes.length > 0
              ? {
                  sizes: {
                    create: l.sizes.map((s) => ({
                      sizeId: s.sizeId,
                      qtyPerUnit: s.qtyPerUnit,
                      effectiveQty: s.effectiveQty,
                      totalCost: s.totalCost,
                    })),
                  },
                }
              : {}),
          })),
        },
      },
      include: bomInclude,
    })
  } catch (err) {
    rethrowVersionClash(err, source.style.code, targetColour, targetVersion)
  }

  await writeAuditLog(req, {
    module: MODULE,
    action: 'CREATE',
    entityType: 'BOM',
    entityId: created!.id,
    after: created,
  })

  res.status(201).json({
    success: true,
    message: `Copied to ${bomName(created!.style.code, targetColour)} v${targetVersion}. It is a draft until you approve it.`,
    data: forViewer(req, (await withSampleRecord([created!]))[0]),
  })
})

router.delete('/bom/:id', requirePermission(MODULE, 'delete'), async (req: AuthRequest, res) => {
  const before = await prisma.bOM.findUnique({
    where: { id: req.params.id },
    include: { style: { select: { code: true } } },
  })
  if (!before) throw new AppError('BOM not found', 404, 'NOT_FOUND')
  // A sample's materials are built from it (16 Dec 2026, part 2): it stays while one is.
  const inSample = await prisma.sampleMaterial.findFirst({
    // A released round keeps its own rows; only a draft round still being made from it holds it.
    where: { bomId: before.id, round: { state: 'DRAFT' } },
    select: { round: { select: { request: { select: { number: true } } } } },
  })
  if (inSample)
    throw new AppError(`Sample ${inSample.round.request.number} is made from this BOM.`, 409, 'BOM_IN_SAMPLE')

  /*
   * Deleted for good (3 Dec 2026, the owner: delete on every master, Admin
   * and Super Admin only): only a BOM nothing points at — no order, MO or
   * costing (lib/recordUses); its own lines go with it. One in use is refused,
   * saying what uses it, and can be retired instead.
   */
  if (req.query.permanent === 'true') {
    if (!req.user?.superAdmin && !isAdmin(req.user)) {
      throw new AppError('Only an Admin or Super Admin can delete a BOM for good. Make it obsolete instead.', 403, 'ADMIN_ONLY')
    }
    const uses = await usesOfRecord(prisma, tableOf('bOM') ?? 'boms', before.id)
    const name = `${before.style.code}${before.color ? ` ${before.color}` : ''} v${before.version}`
    if (uses.length) {
      throw new AppError(`${name} is used by ${uses.map((u) => u.label).join(', ')}, so it can't be deleted. Make it obsolete instead.`, 409, 'IN_USE')
    }
    await prisma.bOM.delete({ where: { id: before.id } })
    await writeAuditLog(req, { module: MODULE, action: 'DELETE', entityType: 'BOM', entityId: before.id, before, after: { deleted: true } })
    return res.json({ success: true, message: `${name} deleted.` })
  }

  // Retiring is both halves at once: it stops being offered, and it stops being
  // the version an order is costed against.
  const after = await prisma.bOM.update({
    where: { id: before.id },
    data: { isActive: false, status: 'OBSOLETE', updatedById: req.user!.id },
  })

  await writeAuditLog(req, {
    module: MODULE,
    action: 'DELETE',
    entityType: 'BOM',
    entityId: before.id,
    before,
    after,
  })

  res.json({
    success: true,
    message: `${bomColoursName(before.style.code, before)} v${before.version} is obsolete now: it is not offered on new orders.`,
  })
})

export default router
