import type { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

/**
 * The Indian financial year runs April to March, so anything before April
 * belongs to the year that started the previous calendar year. Hard-coding
 * "2425" left the seeded document numbers two years stale.
 */
export function currentFinancialYear(now = new Date()): string {
  const startYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1
  return `${String(startYear).slice(2)}${String(startYear + 1).slice(2)}`
}

export const CURRENT_FY = currentFinancialYear()

/**
 * Everything a fresh install needs before anyone can sign in: the company, the
 * roles, the permission matrix, the units, categories, tax rates and number
 * series. No customers, no suppliers, no items — nothing that belongs to one
 * particular mill.
 *
 * That split is deliberate. This file has to run unchanged for LD Cotton Mills
 * and for whoever buys the system next, so anything invented for a
 * demonstration lives in seed-demo.ts and never in here.
 */
export async function seedCore(prisma: PrismaClient) {
  console.log('🌱 Seeding LD ERP Solution database...')

  // 1. Company
  // The real registered details, read from the company's live Absolute ERP.
  // These print on every invoice, challan and purchase order, so the earlier
  // placeholder (Surat, Gujarat, GSTIN 24XXXXX0000X1Z5) had to go.
  const company = await prisma.company.upsert({
    where: { id: 'company-1' },
    update: {
      name: 'LD Cotton Mills',
      address: '2nd Floor, AC Building, Rajlaxmi Industrial Complex, Kalher',
      city: 'Bhiwandi, Thane',
      state: 'Maharashtra',
      stateCode: '27',
      pincode: '421302',
      gstin: '27AAFFL6946D1Z7',
      email: 'accounts1@ldcottonmills.com',
      phone: '8169815948',
      currentFY: CURRENT_FY,
      booksStartDate: new Date('2025-04-01'),
    },
    create: {
      id: 'company-1',
      name: 'LD Cotton Mills',
      address: '2nd Floor, AC Building, Rajlaxmi Industrial Complex, Kalher',
      city: 'Bhiwandi, Thane',
      state: 'Maharashtra',
      /// First two digits of the GSTIN. Place of supply is decided from this.
      stateCode: '27',
      pincode: '421302',
      gstin: '27AAFFL6946D1Z7',
      phone: '8169815948',
      email: 'accounts1@ldcottonmills.com',
      currentFY: CURRENT_FY,
      fyStartMonth: 4,
      booksStartDate: new Date('2025-04-01'),
    },
  })

  // 2. Roles
  const adminRole = await prisma.role.upsert({
    where: { name: 'Admin' },
    update: {},
    create: { name: 'Admin', description: 'Full access to all modules', isSystem: true },
  })

  const mdRole = await prisma.role.upsert({
    where: { name: 'MD' },
    update: {},
    create: { name: 'MD', description: 'Managing Director — read-only + approvals', isSystem: true },
  })

  const accountsRole = await prisma.role.upsert({
    where: { name: 'Accounts Manager' },
    update: {},
    create: { name: 'Accounts Manager', description: 'Accounts & Finance module access' },
  })

  const productionRole = await prisma.role.upsert({
    where: { name: 'Production Manager' },
    update: {},
    create: { name: 'Production Manager', description: 'Production module access' },
  })

  const storeRole = await prisma.role.upsert({
    where: { name: 'Store Manager' },
    update: {},
    create: { name: 'Store Manager', description: 'Inventory & Purchase access' },
  })

  // The merchandiser runs a sample request end to end: the buyer's tech pack,
  // the purchase orders for sample fabric and trims, the making and outside
  // work, dispatch to the buyer and the sample's cost sheet. Their grants are
  // in step 10.
  //
  // Unlike the roles above, which this seed has always made, 'Merchandiser' is
  // a name an administrator may already have given a role of their own in
  // Settings → People, perhaps with view-only rights. The grants are added only
  // when this run makes the role, so a hand-made role of that name is never
  // widened behind its owner's back. Rights for it are then set in People.
  const merchandiserExisted = await prisma.role.findUnique({
    where: { name: 'Merchandiser' },
    select: { id: true },
  })
  const merchandiserRole = await prisma.role.upsert({
    where: { name: 'Merchandiser' },
    update: {},
    create: { name: 'Merchandiser', description: 'Sampling, and purchase for sample materials' },
  })

  // 3. Admin User
  const hashedPassword = await bcrypt.hash('Admin@123', 12)
  await prisma.user.upsert({
    where: { email: 'admin@ldcottonmills.com' },
    update: {},
    create: {
      name: 'Admin User',
      email: 'admin@ldcottonmills.com',
      passwordHash: hashedPassword,
      roleId: adminRole.id,
      status: 'ACTIVE',
    },
  })

  await prisma.user.upsert({
    where: { email: 'md@ldcottonmills.com' },
    update: {},
    create: {
      name: 'Managing Director',
      email: 'md@ldcottonmills.com',
      phone: '+91 9999999998',
      passwordHash: await bcrypt.hash('MD@12345', 12),
      roleId: mdRole.id,
      status: 'ACTIVE',
    },
  })

  // 4. Brands
  await prisma.brand.upsert({
    where: { id: 'brand-ld' },
    update: {},
    create: {
      id: 'brand-ld',
      companyId: company.id,
      name: 'LD Cotton Mills',
      type: 'LD_COTTON_MILLS',
      description: 'Main B2B and job work brand',
      isActive: true,
    },
  })

  await prisma.brand.upsert({
    where: { id: 'brand-vhagar' },
    update: {},
    create: {
      id: 'brand-vhagar',
      companyId: company.id,
      name: 'VHAGAR',
      type: 'VHAGAR',
      description: 'Premium own fashion brand',
      isActive: true,
    },
  })

  // 5. Departments — the processes LD's floor actually runs, taken from their
  // live Absolute setup. The earlier list folded four separate QC checkpoints
  // into one "Quality Control", which makes it impossible to tell whether
  // pieces are failing at cutting or at final inspection.
  const deptData = [
    { name: 'Cutting', code: 'CUT', sortOrder: 10 },
    { name: 'Cutting QC', code: 'CUTQC', sortOrder: 20 },
    { name: 'Fusing', code: 'FUS', sortOrder: 30 },
    { name: 'Embroidery', code: 'EMB', sortOrder: 40 },
    { name: 'Embroidery QC', code: 'EMBQC', sortOrder: 50 },
    { name: 'Stitching', code: 'STI', sortOrder: 60 },
    { name: 'Line QC', code: 'LINEQC', sortOrder: 70 },
    { name: 'Kaj Button', code: 'KAJ', sortOrder: 80 },
    { name: 'Washing', code: 'WSH', sortOrder: 90 },
    { name: 'Finishing', code: 'FIN', sortOrder: 100 },
    { name: 'Final QC', code: 'FINQC', sortOrder: 110 },
    { name: 'Packing', code: 'PKG', sortOrder: 120 },
    { name: 'Job Work', code: 'JW', sortOrder: 130 },
    { name: 'Store', code: 'STR', sortOrder: 200 },
    { name: 'Accounts', code: 'ACC', sortOrder: 210 },
    { name: 'HR & Admin', code: 'HR', sortOrder: 220 },
  ]

  const departments = new Map<string, string>()
  for (const d of deptData) {
    const dept = await prisma.department.upsert({
      where: { code: d.code },
      update: { name: d.name },
      create: { name: d.name, code: d.code, companyId: company.id },
    })
    departments.set(d.code, dept.id)
  }

  // An earlier seed had a single catch-all "Quality Control" department. It is
  // superseded by the four real checkpoints above, and leaving it active would
  // let entries land in a bucket that hides where pieces are actually failing.
  await prisma.department.updateMany({
    where: { code: 'QC' },
    data: { isActive: false, name: 'Quality Control (superseded)' },
  })

  // 5b. One operation per production process, so a routing has something to
  // point at. SMVs are left blank — they are measured on the floor, not guessed.
  // Each with what it does (5 Dec 2026): left out, every process was "Other",
  // Cutting too, and no routing could start with cutting. Set on create only,
  // so a kind changed by hand is not put back.
  const kindOf: Record<string, 'CUTTING' | 'STITCHING' | 'FINISHING' | 'QC' | 'PACKING'> = {
    CUT: 'CUTTING',
    CUTQC: 'QC',
    EMBQC: 'QC',
    LINEQC: 'QC',
    FINQC: 'QC',
    STI: 'STITCHING',
    FIN: 'FINISHING',
    PKG: 'PACKING',
  }
  const operationData = deptData
    .filter((d) => !['STR', 'ACC', 'HR'].includes(d.code))
    .map((d) => ({ code: `OP-${d.code}`, name: d.name, deptCode: d.code, sortOrder: d.sortOrder, kind: kindOf[d.code] ?? 'OTHER' }))

  for (const op of operationData) {
    await prisma.operation.upsert({
      where: { code: op.code },
      update: { name: op.name, sortOrder: op.sortOrder },
      create: {
        code: op.code,
        name: op.name,
        sortOrder: op.sortOrder,
        kind: op.kind,
        departmentId: departments.get(op.deptCode)!,
      },
    })
  }

  // 5c. Workstations. At LD most stitching and finishing is done by outside
  // units rather than on their own floor, so the in-house ones are seeded and
  // the job-work units are added against their supplier record as they are set up.
  const workstationData = [
    { code: 'WS-CUT-01', name: 'Cutting Table 1', deptCode: 'CUT' },
    { code: 'WS-CUT-02', name: 'Cutting Table 2', deptCode: 'CUT' },
    { code: 'WS-FUS-01', name: 'Fusing Machine', deptCode: 'FUS' },
    { code: 'WS-KAJ-01', name: 'Kaj Button Unit', deptCode: 'KAJ' },
    { code: 'WS-FIN-01', name: 'Finishing Line 1', deptCode: 'FIN' },
    { code: 'WS-PKG-01', name: 'Packing Bench', deptCode: 'PKG' },
  ]

  for (const w of workstationData) {
    await prisma.workstation.upsert({
      where: { code: w.code },
      update: { name: w.name },
      create: {
        code: w.code,
        name: w.name,
        type: 'IN_HOUSE',
        departmentId: departments.get(w.deptCode)!,
      },
    })
  }

  // 5d. Size runs. A shirt is cut as a size run and that breakup has to survive
  // from the order through cutting to the invoice, so sizes are records rather
  // than typed-in text.
  const sizeGroups = [
    {
      name: "Men's Shirt (Alpha)",
      gender: 'MALE',
      sizes: ['S', 'M', 'L', 'XL', 'XXL', '3XL'],
    },
    {
      name: "Men's Shirt (Collar)",
      gender: 'MALE',
      sizes: ['38', '40', '42', '44', '46', '48'],
    },
    {
      name: "Men's Trouser (Waist)",
      gender: 'MALE',
      sizes: ['28', '30', '32', '34', '36', '38', '40'],
    },
  ]

  for (const g of sizeGroups) {
    const group = await prisma.sizeGroup.upsert({
      where: { name: g.name },
      update: {},
      create: { name: g.name, gender: g.gender },
    })
    for (const [i, code] of g.sizes.entries()) {
      await prisma.size.upsert({
        where: { sizeGroupId_code: { sizeGroupId: group.id, code } },
        update: { sequence: i },
        create: { sizeGroupId: group.id, code, label: code, sequence: i },
      })
    }
  }

  // 5e. The extras LD already bills on top of the goods. Each carries its own
  // GST rate, so none of them can be folded into the garment value.
  const chargeTypes = [
    { name: 'Transport Charges', defaultGstRate: 5, applyOnSale: true, applyOnPurchase: true },
    { name: 'Freight / Courier', defaultGstRate: 18, applyOnSale: true, applyOnPurchase: true },
    { name: 'Dyeing Charges', defaultGstRate: 5, applyOnSale: true, applyOnPurchase: true },
    { name: 'Packing Charges', defaultGstRate: 18, applyOnSale: true, applyOnPurchase: false },
  ]

  for (const c of chargeTypes) {
    await prisma.chargeType.upsert({ where: { name: c.name }, update: {}, create: c })
  }

  // 5f. Direct sales still need a broker record, or every order would have to
  // leave the field blank and the brokerage report would have a hole in it.
  await prisma.broker.upsert({
    where: { code: 'SELF' },
    update: {},
    create: {
      code: 'SELF',
      name: 'Direct (no agent)',
      brokeragePercent: 0,
    },
  })

  // 6. Warehouse
  await prisma.warehouse.upsert({
    where: { code: 'WH-MAIN' },
    update: {},
    create: {
      companyId: company.id,
      name: 'Main Warehouse',
      code: 'WH-MAIN',
      address: 'Factory Premises',
    },
  })

  // 7. UOMs
  const uoms = [
    { name: 'Meter', symbol: 'mtr' },
    { name: 'Kilogram', symbol: 'kg' },
    { name: 'Piece', symbol: 'pcs' },
    { name: 'Set', symbol: 'set' },
    { name: 'Roll', symbol: 'roll' },
    { name: 'Dozen', symbol: 'doz' },
    { name: 'Box', symbol: 'box' },
    { name: 'Gram', symbol: 'gm' },
  ]

  for (const uom of uoms) {
    await prisma.uOM.upsert({ where: { symbol: uom.symbol }, update: {}, create: uom })
  }

  // 8. Item Categories
  const cats = ['Fabric', 'Thread', 'Buttons & Fasteners', 'Labels & Tags', 'Packing Material', 'Trims & Accessories', 'Finished Goods']
  for (const cat of cats) {
    // Finished Goods under its own tab, so an item filed there is a finished garment with a style (31 Dec 2026).
    await prisma.itemCategory.upsert({ where: { name: cat }, update: {}, create: { name: cat, ...(cat === 'Finished Goods' ? { itemGroup: 'FINISHED_GOODS' as const } : {}) } })
  }

  // 9. Number Series, for the financial year we are actually in.
  const series = [
    { docType: 'SO', prefix: 'SO' },
    { docType: 'PO', prefix: 'PO' },
    { docType: 'MO', prefix: 'MO' },
    { docType: 'SAMPLE', prefix: 'SMP' },
    // Samples sent to the buyer: their own challan, apart from the sales one.
    { docType: 'SDC', prefix: 'SDC' },
    { docType: 'GRN', prefix: 'GRN' },
    { docType: 'INV', prefix: 'INV' },
    // Our booking reference for a supplier's bill. The supplier's own invoice
    // number is recorded separately — this one only has to be unique here.
    { docType: 'PB', prefix: 'PB' },
    { docType: 'SP', prefix: 'SP' },
    { docType: 'MR', prefix: 'MR' },
    { docType: 'DC', prefix: 'DC' },
    // A dispatch's packing list (barcodes Phase 4).
    { docType: 'PL', prefix: 'PL' },
    { docType: 'JW', prefix: 'JW' },
    { docType: 'CN', prefix: 'CN' },
    // The four adjustment series, one per kind of document.
    //
    // Separate runs rather than one shared one: our own claim, the supplier's
    // credit note and the supplier's debit note are three different documents
    // with three different signatures on them, and a shared series makes
    // "DN-2627-0007" ambiguous about whose it is while punching holes in a run
    // that has to be unbroken. DN was already here; the other three were added
    // when the model stopped pretending an adjustment was either a debit or a
    // credit.
    { docType: 'DN', prefix: 'DN' },
    { docType: 'SCN', prefix: 'SCN' },
    { docType: 'SDN', prefix: 'SDN' },
    { docType: 'PADJ', prefix: 'PADJ' },
    { docType: 'VCH', prefix: 'VCH' },
    // Stock moving between our own stores, and a correction after a count.
    // Both used to leave nothing but a ledger row tagged with the clock.
    { docType: 'STN', prefix: 'STN' },
    { docType: 'ADJ', prefix: 'ADJ' },
    // A customer's own material in, our fabric out to an outside unit, and what
    // comes back from one. JW already existed and is the outward challan.
    { docType: 'CGRN', prefix: 'CGRN' },
    { docType: 'JWR', prefix: 'JWR' },
    // A customer's own material going back to them unworked.
    { docType: 'CMR', prefix: 'CMR' },
    // A Job Work In receipt's own lot (5 Dec 2026): JWLOT-2627-00001, its
    // materials -01, -02 under it. A new run each year; not purchase's LOT.
    { docType: 'JWLOT', prefix: 'JWLOT', padding: 5 },
    // An opening-stock entry's own lot (22 Dec 2026): OPLOT-2627-00001, its materials -01, -02 under it.
    { docType: 'OPLOT', prefix: 'OPLOT', padding: 5 },
    // A stock-in's and a supplier's replacement goods' own lots (22 Dec 2026): SILOT-2627-00001-01, RPLOT-2627-00001-01.
    { docType: 'SILOT', prefix: 'SILOT', padding: 5 },
    { docType: 'RPLOT', prefix: 'RPLOT', padding: 5 },
    // A wash lot (docs/16 R25): bundles of one order washed together, WL-2627-0001.
    { docType: 'WL', prefix: 'WL', padding: 4 },
    // A job work order made from a store (docs/15): the agreement the challans
    // go out on. The floor's orders keep their MO-…-JW1 numbers.
    { docType: 'JWO', prefix: 'JWO' },
    // A job work inspection (docs/15, Phase 3): JWQ-2627-0001.
    { docType: 'JWQ', prefix: 'JWQ' },
    // Packed garments into the finished-goods store, quotations to buyers, and
    // the buyer's payment in. Each was numbered from a series nothing set up.
    { docType: 'FGR', prefix: 'FGR' },
    { docType: 'QT', prefix: 'QT' },
    { docType: 'RCPT', prefix: 'RCPT' },
    // The books: vouchers typed in Accounts, one run per type as the
    // accountant numbers them. Accounts also makes these on first use.
    { docType: 'PV', prefix: 'PV' },
    { docType: 'RV', prefix: 'RV' },
    { docType: 'CV', prefix: 'CV' },
    { docType: 'JV', prefix: 'JV' },
  ]

  for (const s of series) {
    /*
     * One series per document type, not one per year.
     *
     * The upsert below is keyed on (company, docType, financialYear), which is
     * the right unique key for the table and the wrong question to ask here.
     * The mill numbers its purchase orders on a single running sequence with
     * no year on it — `PO-0004`, not `PO-2627-0004` — so a re-seed did not
     * match that row and quietly added a second PO series for the current
     * year, sitting at zero. `nextDocumentNumber` prefers the series whose
     * year matches the document's, so the next purchase order would have come
     * out `PO-2627-0001` and restarted a sequence four orders in.
     *
     * Found on 23 Sep 2026, after exactly that happened. The seed's job is to
     * make sure a type *has* a series, so that is what it now checks.
     */
    const already = await prisma.numberSeries.findFirst({
      where: { companyId: company.id, docType: s.docType },
      select: { id: true },
    })
    if (already) continue

    await prisma.numberSeries.upsert({
      where: {
        companyId_docType_financialYear: {
          companyId: company.id,
          docType: s.docType,
          financialYear: CURRENT_FY,
        },
      },
      update: {},
      create: {
        ...s,
        financialYear: CURRENT_FY,
        companyId: company.id,
        separator: '-',
        lastNumber: 0,
        padding: s.padding ?? 4,
      },
    })
  }

  // 9b. GST rates. 5% is the rate LD confirmed for garments and the only rate
  // configured in their live Absolute account; the others are offered because
  // job work and freight are charged at different rates on the same invoice.
  // Have the rates confirmed by the CA before treating any of them as settled.
  const taxRates = [
    { name: 'GST 0%', rate: 0, isDefault: false },
    { name: 'GST 5%', rate: 5, isDefault: true },
    { name: 'GST 12%', rate: 12, isDefault: false },
    { name: 'GST 18%', rate: 18, isDefault: false },
  ]

  for (const t of taxRates) {
    await prisma.taxRate.upsert({
      where: { companyId_name: { companyId: company.id, name: t.name } },
      // isDefault is corrected on an existing install too — an earlier seed
      // marked 12% as the default, which is not the rate LD charges.
      update: { rate: t.rate, isDefault: t.isDefault },
      create: { ...t, companyId: company.id },
    })
  }

  // 9c. TDS sections. Only the entries LD confirmed a rate for are seeded —
  // commission (194H), rent (194I) and salary showed up in their old system
  // too, but without a readable rate, so those are left for LD to add
  // themselves from Settings rather than guessed at here.
  const tdsSections = [
    { section: '194C', label: 'Contractor payments — Individual/HUF', rate: 1, isDefault: false },
    { section: '194C', label: 'Contractor payments — Company/Others', rate: 2, isDefault: false },
    { section: '194J', label: 'Technical services fees', rate: 2, isDefault: false },
    { section: '194J', label: 'Professional fees', rate: 10, isDefault: false },
  ]

  for (const t of tdsSections) {
    await prisma.tdsSection.upsert({
      where: { companyId_section_label: { companyId: company.id, section: t.section, label: t.label } },
      update: { rate: t.rate, isDefault: t.isDefault },
      create: { ...t, companyId: company.id },
    })
  }

  // 10. Permission matrix (module x action), then wire it to the roles.
  // Without these rows every non-Admin user is refused by requirePermission.
  const MODULES = [
    'dashboard', 'masters', 'sales', 'purchase', 'inventory',
    'production', 'sampling', 'accounts', 'hr', 'vhagar', 'maintenance', 'ai', 'settings', 'admin',
  ]
  /*
   * `post` is separate from `approve` on purpose.
   *
   * A purchase note is agreed by one desk and put through the books by
   * another: the purchase manager approves that the mill is owed the money,
   * and accounts decides when it comes off the payable. Folding the second
   * into `approve` would mean giving the accounts desk the right to approve
   * purchase orders in order to let them post a debit note — which is the
   * opposite of what separating the two is for.
   *
   * Seeded across every module rather than only purchase, because the matrix
   * is a matrix and a sparse action is cheaper than a special case. Nothing
   * else guards on it yet.
   */
  const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export', 'post']

  const permissionIds = new Map<string, string>()
  for (const module of MODULES) {
    for (const action of ACTIONS) {
      const perm = await prisma.permission.upsert({
        where: { module_action: { module, action } },
        update: {},
        create: { module, action },
      })
      permissionIds.set(`${module}:${action}`, perm.id)
    }
  }

  /** Grant every action on the listed modules. */
  const full = (...modules: string[]) =>
    modules.flatMap((m) => ACTIONS.map((a) => `${m}:${a}`))
  /** Grant only the listed actions on the listed modules. */
  const only = (actions: string[], ...modules: string[]) =>
    modules.flatMap((m) => actions.map((a) => `${m}:${a}`))

  const roleGrants: Array<{ roleId: string; grants: string[] }> = [
    // Admin holds the whole matrix. requirePermission also short-circuits on
    // the Admin role, but the rows are seeded so the UI can render them.
    { roleId: adminRole.id, grants: full(...MODULES) },

    // MD/CEO reviews and signs off; they do not key in transactions.
    {
      roleId: mdRole.id,
      grants: only(['view', 'approve', 'export', 'post'], ...MODULES),
    },

    {
      roleId: accountsRole.id,
      grants: [
        ...full('accounts'),
        ...only(['view', 'export'], 'dashboard', 'masters', 'sales', 'purchase', 'ai'),
        ...only(['view'], 'inventory', 'production'),
        // Accounts put debit and credit notes through the books. They still
        // cannot raise one, approve one, or touch a purchase order.
        ...only(['post'], 'purchase'),
      ],
    },

    {
      roleId: productionRole.id,
      grants: [
        ...full('production', 'maintenance'),
        ...only(['view', 'export'], 'dashboard', 'masters', 'inventory', 'ai'),
        ...only(['view'], 'sales'),
      ],
    },

    {
      roleId: storeRole.id,
      grants: [
        ...full('inventory', 'purchase'),
        ...only(['view', 'export'], 'dashboard', 'masters', 'ai'),
        ...only(['view'], 'production'),
      ],
    },

    // Only when this run made the role; see step 2.
    ...(merchandiserExisted
      ? []
      : [
          {
            roleId: merchandiserRole.id,
            grants: [
              // Approve covers releasing a round, passing its QC, recording the
              // buyer's decision, handover and cancellation — all the
              // merchandiser's own calls. Delete is not given: a request is
              // cancelled with a reason, never removed.
              ...only(['view', 'create', 'edit', 'approve', 'export'], 'sampling'),
              // They raise and amend the purchase orders that buy sample
              // material. Deleting purchase documents and posting notes to the
              // books stay with the purchase desk and accounts.
              ...only(['view', 'create', 'edit'], 'purchase'),
              // Stock is view only, which for now leaves issuing sample material
              // to Admin alone: an issue needs inventory edit as well as
              // sampling edit, and the Store Manager, who has inventory edit,
              // has no sampling rights. Who issues is settled when issuing from
              // the Sample Store is reworked (phase 4 of the sampling plan).
              ...only(['view'], 'dashboard', 'masters', 'inventory'),
            ],
          },
        ]),
  ]

  for (const { roleId, grants } of roleGrants) {
    for (const key of grants) {
      const permissionId = permissionIds.get(key)
      if (!permissionId) continue
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId, permissionId } },
        update: {},
        create: { roleId, permissionId },
      })
    }
  }

  console.log(`   Seeded ${permissionIds.size} permissions across ${roleGrants.length} roles`)

  console.log('✅ Core data seeded.')
  console.log('')
  console.log('📋 Default credentials:')
  console.log('   Admin: admin@ldcottonmills.com / Admin@123')
  console.log('   MD:    md@ldcottonmills.com    / MD@12345')

  // Handed back so the demo seed can hang its own records off the same
  // company and departments instead of looking them up again.
  return { company, departments }
}
