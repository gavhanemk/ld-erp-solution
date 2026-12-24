import { prisma } from '@ld-erp/database'
import { AppError } from '../middleware/errorHandler'
import { fromGstin } from './gstStates'

/**
 * The letterhead and wording a printed document needs.
 *
 * Returned by the module that owns the document — a purchase clerk can print a
 * purchase order without also being allowed into Settings, which is where this
 * information is edited.
 */

export interface PrintHeader {
  company: {
    name: string
    legalName: string | null
    manufacturerOf: string | null
    address: string | null
    city: string | null
    state: string | null
    stateCode: string | null
    pincode: string | null
    /** The second address (HO), printed under the address. */
    address2: string | null
    gstin: string | null
    pan: string | null
    phone: string | null
    email: string | null
    website: string | null
    logoUrl: string | null
    signatureUrl: string | null
    bankName: string | null
    bankBranch: string | null
    bankAccount: string | null
    bankIFSC: string | null
    upiId: string | null
  }
  template: {
    docType: string
    title: string
    termsText: string | null
    declaration: string | null
    footerNote: string | null
    showHsn: boolean
    showAmountInWords: boolean
    showBankDetails: boolean
    showSignature: boolean
    copies: string[]
  }
  /** Who the supplier invoices: the purchase enquiry's Bill To box (ENQ only). */
  billTo?: BillTo
}

/**
 * The Bill To on a purchase enquiry (5 Dec 2026): the group's office, not the
 * mill — the goods come to the mill (Ship to), the bill goes to Mumbai. It was
 * written into the sheet; now it is edited in Settings → Documents and kept
 * as an app setting, no column of its own. Until saved, the address the sheet
 * always printed.
 */
export interface BillTo {
  name: string
  /** One line per printed line. */
  address: string
  gstin: string | null
}

export const PURCHASE_BILL_TO_KEY = 'purchaseBillTo'

export const DEFAULT_PURCHASE_BILL_TO: BillTo = {
  name: 'Linkd',
  address: [
    'Essgee Option One, 3rd Floor,',
    'Office No. 333-338, Near Tilak Bhavan,',
    'Opp. Indiabulls, Senapati Bapat Marg, Prabhadevi,',
    'Mumbai - 400013',
  ].join('\n'),
  gstin: null,
}

export async function getPurchaseBillTo(): Promise<BillTo> {
  const row = await prisma.appSetting.findFirst({ where: { key: PURCHASE_BILL_TO_KEY }, select: { value: true } })
  const v = (row?.value ?? null) as Partial<BillTo> | null
  if (!v || typeof v.name !== 'string' || !v.name.trim()) return DEFAULT_PURCHASE_BILL_TO
  return {
    name: v.name.trim(),
    address: typeof v.address === 'string' ? v.address : '',
    gstin: typeof v.gstin === 'string' && v.gstin.trim() ? v.gstin.trim() : null,
  }
}

/**
 * Terms a document starts with until its template in Settings → Documents is
 * saved with its own: shown there to edit, and printed meanwhile. The tax
 * invoice's are the commercial terms of the mill's old invoice (28 Nov 2026).
 */
/**
 * A title saved as an earlier default reads as the default: ORDER CONFIRMATION
 * on the sales order (28 Nov 2026), JOB WORK CHALLAN on the job-work challan
 * (29 Nov 2026).
 */
export const staleTitle = (docType: string, title: string | null | undefined) => {
  const t = title?.trim().toUpperCase()
  return (
    (docType === 'SO' && t === 'ORDER CONFIRMATION') ||
    (docType === 'JW' && t === 'JOB WORK CHALLAN') ||
    // "Customer Material" became Job Work In (2 Dec 2026): a template saved with the old title prints the new one.
    (docType === 'CGRN' && t === 'CUSTOMER MATERIAL RECEIPT') ||
    (docType === 'CMS' && t === 'CUSTOMER MATERIAL STATEMENT') ||
    // "Job Card" read as Job Work: renamed Work Card (17 Dec 2026).
    (docType === 'JC' && t === 'JOB CARD')
  )
}

export const DEFAULT_TERMS: Record<string, string> = {
  INV: [
    'Interest will be charged @ 18% p.a. after the due date.',
    'All payments should be made by A/c payee cheque or draft only. Do not give cash to anyone or deposit cash in our bank account.',
    'Any claim for rate or quality should be notified within 24 hours of delivery.',
    'Our responsibility ceases once the goods are handed over to the carriers.',
    'Any deduction like brokerage, commission or cash discount will be on the basic amount.',
    'If any dispute arises regarding this transaction, it shall be referred to the Fabric Suppliers Association, Mumbai, for decision under its arbitration rules, and the award made thereunder shall be binding on both parties.',
    'Subject to Mumbai jurisdiction.',
  ].join('\n'),
}

const DEFAULT_TITLES: Record<string, string> = {
  INV: 'TAX INVOICE',
  RCPT: 'PAYMENT RECEIPT',
  QT: 'QUOTATION',
  CN: 'CREDIT NOTE',
  // What the buyer receives back for their PO. "SALES ORDER", as the mill's
  // old system printed it (the user, 28 Nov 2026) — it was ORDER CONFIRMATION.
  SO: 'SALES ORDER',
  PO: 'PURCHASE ORDER',
  // Not an order, and the heading is the first thing that says so. A supplier
  // holding a sheet headed PURCHASE ORDER will treat it as one.
  ENQ: 'PURCHASE REQUISITION',
  // Goods going to the customer, job-work orders included: one title for all.
  DC: 'DELIVERY CHALLAN',
  // What is in each carton of a dispatch (barcodes Phase 4): travels with the challan.
  PL: 'PACKING LIST',
  // Our goods going out to a job worker (section 143, rule 55): a different
  // document from the delivery challan, and named so it is never taken for
  // one (the user, 28 Nov 2026). Tally calls it "Job Work Out".
  // Rule 55's name for it; "Job Work — Material Sent for Processing" prints under
  // it, which keeps it apart from the sales challan (the user, 29 Nov 2026).
  JW: 'DELIVERY CHALLAN',
  // One Receive back: the receipts it made, on one sheet (docs/15 Phase 3).
  JWB: 'JOB WORK GOODS RECEIVED',
  // What the job worker is asked to do, at what rate, by when (docs/15). Not a
  // challan: nothing moves on it, so it never travels with the goods.
  JWO: 'JOB WORK ORDER',
  // Samples going to the buyer: not stock and not a sale, so not the sales challan.
  SDC: 'SAMPLE DELIVERY CHALLAN',
  // What a sample cost: the buyer's statement, and our own sheet line by line.
  SCS: 'SAMPLE CHARGES',
  SCOST: 'SAMPLE COST SHEET',
  CMR: 'DELIVERY CHALLAN (RETURN)',
  CGRN: 'JOB WORK IN RECEIPT',
  // Our own booking record of a supplier's invoice, not a tax invoice we issue.
  // Calling it one on paper would be claiming to have raised it.
  PB: 'PURCHASE BILL',
  // What the mill's old system called it, word for word, because this is the
  // sheet a store keeper and a supplier's driver both already know by name.
  GRN: 'GOODS RECEIPT NOTE',
  // Ours, addressed to the supplier — a claim for money back.
  DN: 'DEBIT NOTE',
  // Goods physically leaving for the supplier. "Challan" because that is what
  // the security gate and the transporter both ask for by name; the debit note
  // it produces is a separate sheet with its own heading.
  PRC: 'PURCHASE RETURN CHALLAN',
  // Theirs. We are recording what they sent us, so the sheet says so rather
  // than pretending the mill issued a credit note to itself.
  SCN: "SUPPLIER'S CREDIT NOTE",
  // The store's own papers. A department signs the issue slip for what it was
  // handed; the transfer note travels with the goods; the count sheet goes to
  // the rack and comes back written on.
  MR: 'MATERIAL ISSUE SLIP',
  STN: 'STOCK TRANSFER NOTE',
  COUNT: 'STOCK COUNT SHEET',
  // The floor's own papers: the card that travels with the bundles from one
  // department to the next, and the cutting room's record of a lay.
  PTC: 'PROCESS TRANSFER CARD',
  CUT: 'CUTTING SHEET',
  // "Job card" read as Job Work (the owner, 17 Dec 2026) — this has nothing to
  // do with that: it's the card that follows one colour through the stages.
  JC: 'WORK CARD',
  SHEET: 'PROCESS SHEET',
  // Statements for people outside the mill: a customer's material with us,
  // and a job worker's account of what they were sent and sent back.
  CMS: 'JOB WORK IN STATEMENT',
  JWS: 'JOB WORK STATEMENT',
  // The books: a voucher as the accountant files it, and a party's account as
  // it is sent to them.
  VCH: 'VOUCHER',
  SOA: 'STATEMENT OF ACCOUNT',
  // Purchase papers first drawn for the preview shown before saving (5 Dec
  // 2026): money paid out to a supplier, and the quality check of a receipt.
  SPAY: 'PAYMENT VOUCHER',
  QC: 'QUALITY CHECK REPORT',
}

export async function getPrintHeader(docType: string): Promise<PrintHeader> {
  const company = await prisma.company.findFirst()
  if (!company) throw new AppError('Company profile is not set up yet', 409, 'NO_COMPANY')

  const template = await prisma.documentTemplate.findUnique({
    where: { companyId_docType: { companyId: company.id, docType } },
  })

  return {
    company: {
      name: company.name,
      legalName: company.legalName,
      // "Manufacturer of: ..." under the name on the tax invoice (28 Nov 2026).
      manufacturerOf: company.manufacturerOf,
      address: company.address,
      city: company.city,
      state: company.state,
      stateCode: company.stateCode,
      pincode: company.pincode,
      address2: company.address2,
      gstin: company.gstin,
      // A PAN never entered is still the one inside the GSTIN (characters 3–12),
      // so the header prints it rather than a dash (28 Nov 2026).
      pan: company.pan || (company.gstin && company.gstin.length >= 12 ? fromGstin(company.gstin)?.pan : null) || null,
      phone: company.phone,
      email: company.email,
      website: company.website,
      logoUrl: company.logoUrl,
      signatureUrl: company.signatureUrl,
      bankName: company.bankName,
      bankBranch: company.bankBranch,
      bankAccount: company.bankAccount,
      bankIFSC: company.bankIFSC,
      upiId: company.upiId,
    },
    // Nothing has to be configured before a document can print. Sensible
    // defaults mean a new install can put paper in front of a supplier on day
    // one, and the wording can be tuned afterwards.
    template: {
      docType,
      // A sales order template saved with the old default heading takes the new one.
      title:
        (staleTitle(docType, template?.title) ? null : template?.title) ??
        DEFAULT_TITLES[docType] ??
        docType,
      // Saved empty counts as not set: the default terms print until real ones are saved.
      termsText: template?.termsText?.trim() ? template.termsText : (DEFAULT_TERMS[docType] ?? null),
      declaration: template?.declaration ?? null,
      footerNote: template?.footerNote ?? null,
      showHsn: template?.showHsn ?? true,
      showAmountInWords: template?.showAmountInWords ?? true,
      showBankDetails: template?.showBankDetails ?? docType === 'INV',
      showSignature: template?.showSignature ?? true,
      copies: template?.copies ?? [],
    },
    // The enquiry's Bill To, from Settings → Documents (5 Dec 2026).
    ...(docType === 'ENQ' ? { billTo: await getPurchaseBillTo() } : {}),
  }
}

/**
 * Writes a rupee amount the way an Indian invoice does. Kept in @ld-erp/shared
 * since 5 Dec 2026, so a document previewed before it is saved words its
 * total exactly as the printed one will.
 */
export { amountInWords } from '@ld-erp/shared'
