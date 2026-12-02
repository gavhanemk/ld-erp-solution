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
    (docType === 'CMS' && t === 'CUSTOMER MATERIAL STATEMENT')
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
  // Our goods going out to a job worker (section 143, rule 55): a different
  // document from the delivery challan, and named so it is never taken for
  // one (the user, 28 Nov 2026). Tally calls it "Job Work Out".
  // Rule 55's name for it; "Job Work — Material Sent for Processing" prints under
  // it, which keeps it apart from the sales challan (the user, 29 Nov 2026).
  JW: 'DELIVERY CHALLAN',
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
  JC: 'JOB CARD',
  SHEET: 'PROCESS SHEET',
  // Statements for people outside the mill: a customer's material with us,
  // and a job worker's account of what they were sent and sent back.
  CMS: 'JOB WORK IN STATEMENT',
  JWS: 'JOB WORK STATEMENT',
  // The books: a voucher as the accountant files it, and a party's account as
  // it is sent to them.
  VCH: 'VOUCHER',
  SOA: 'STATEMENT OF ACCOUNT',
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
  }
}

/**
 * Writes a rupee amount the way an Indian invoice does — lakh and crore, not
 * millions, and always ending in "Only".
 */
export function amountInWords(amount: number): string {
  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
    'Eighteen', 'Nineteen',
  ]
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

  const twoDigit = (n: number): string => {
    if (n < 20) return ones[n]
    return `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`
  }

  const threeDigit = (n: number): string => {
    const hundred = Math.floor(n / 100)
    const rest = n % 100
    return [
      hundred ? `${ones[hundred]} Hundred` : '',
      rest ? twoDigit(rest) : '',
    ]
      .filter(Boolean)
      .join(' ')
  }

  const whole = Math.floor(Math.abs(amount))
  const paise = Math.round((Math.abs(amount) - whole) * 100)

  if (whole === 0 && paise === 0) return 'Rupees Zero Only'

  // Indian grouping: crore, lakh, thousand, then the last three digits.
  const parts: string[] = []
  const crore = Math.floor(whole / 10000000)
  const lakh = Math.floor((whole % 10000000) / 100000)
  const thousand = Math.floor((whole % 100000) / 1000)
  const remainder = whole % 1000

  if (crore) parts.push(`${threeDigit(crore)} Crore`)
  if (lakh) parts.push(`${threeDigit(lakh)} Lakh`)
  if (thousand) parts.push(`${threeDigit(thousand)} Thousand`)
  if (remainder) parts.push(threeDigit(remainder))

  const rupees = parts.join(' ')
  const sign = amount < 0 ? 'Minus ' : ''

  return paise > 0
    ? `${sign}Rupees ${rupees} and ${twoDigit(paise)} Paise Only`
    : `${sign}Rupees ${rupees} Only`
}
