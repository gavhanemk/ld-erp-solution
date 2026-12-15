import { chargeEntryFields, resolveChargeConfigurations, type ChargeEntry, type ChargeResolveOptions } from './chargeConfiguration'
import { chargeSnapshot, type ChargeRow, type ChargeTaxSnapshot } from '@ld-erp/shared'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { CHARGE_TAX_TREATMENTS, priceSaleCharge, type ChargeTaxTreatment, type PricedSaleCharge, type SaleChargeInput, type SaleGoods } from '@ld-erp/shared'
import { AppError } from '../middleware/errorHandler'

/** Sales charges resolve server-side from their master or saved source snapshot.
 * All charge calculations use the shared engine. Goods inheritance is explicit;
 * new configurations default to GST-exclusive, with authorized overrides audited.
 */

export const chargeTreatmentSchema = z.enum(CHARGE_TAX_TREATMENTS as [ChargeTaxTreatment, ...ChargeTaxTreatment[]])

/**
 * The overrides a save made: those on the saved charges that the document did
 * not have before. Each becomes its own audit entry.
 */
export function overridesMade(after: Array<{ chargeTypeId: string; taxSnapshot?: unknown }>, before: Array<{ taxSnapshot?: unknown }> = []) {
  const seen = new Set(before.flatMap((c) => (chargeSnapshot(c.taxSnapshot)?.overrides ?? []).map((o) => `${o.at}|${o.reason}`)))
  return after.flatMap((c) => {
    const snap = chargeSnapshot(c.taxSnapshot)
    return (snap?.overrides ?? []).filter((o) => !seen.has(`${o.at}|${o.reason}`)).map((o) => ({ chargeTypeId: c.chargeTypeId, charge: snap!.name, ...o }))
  })
}

/** A charge row as a sales form sends it. */
export const saleChargeSchema = z.object({
  ...chargeEntryFields,
  chargeTypeId: z.string().min(1, 'Pick the charge'),
  amount: z.number().min(0, 'A charge cannot be negative'),
  /** Only for our own trims on a job-work invoice; any other charge's rate is worked out. */
  gstRate: z.number().min(0).max(100).optional().nullable(),
  /** How GST sits on the figure typed; the charge type's own when not sent. */
  taxTreatment: chargeTreatmentSchema.optional().nullable(),
})

export interface ChargeInput extends ChargeEntry {
  chargeTypeId: string
  amount: number
  gstRate?: number | null
  taxTreatment?: ChargeTaxTreatment | null
  /**
   * Our own trims billed on a job-work invoice: goods of their own, not a
   * cost of delivering the job work, so they keep their own rate (the
   * charge's, else the master's) with GST added on top, like a goods line.
   */
  ownMaterial?: boolean
}

/** A charge checked and ready to price: the engine's input, and whose it is. */
export type ResolvedCharge = SaleChargeInput & { chargeTypeId: string; ownMaterial: boolean; sortOrder: number; config: ChargeTaxSnapshot }

/**
 * Checks each charge against Masters → Charges (it exists, and is on for
 * sales) and settles how it is taxed. A row with nothing in it is dropped.
 * `treatmentByType`: what the order already said for a charge, so an invoice
 * bills the order's charge the way the order priced it when the form leaves
 * the treatment out.
 */
export async function resolveSaleCharges(
  tx: Prisma.TransactionClient,
  input: ChargeInput[] | undefined,
  opts: ChargeResolveOptions & { treatmentByType?: Map<string, ChargeTaxTreatment> } = {},
): Promise<ResolvedCharge[]> {
  const wanted = (input ?? []).filter(c => c.amount > 0)
  const configs = await resolveChargeConfigurations(tx, wanted, 'sales', opts)
  return configs.map((c, i) => {
    const ownMaterial = !!wanted[i].ownMaterial
    const config = { ...c.config }
    if (ownMaterial) { config.followsGoodsRate = false; config.treatment = 'EXCLUSIVE' }
    return { key: c.chargeTypeId, chargeTypeId: c.chargeTypeId, amount: c.amount,
      treatment: config.treatment, followsGoodsRate: config.followsGoodsRate, ownRate: config.ownRate,
      amountMode: config.amountMode, gstApplicable: config.gstApplicable, taxCategory: config.taxCategory, config, ownMaterial, sortOrder: i }
  })
}

/**
 * Priced charges as rows to save. `split`: an invoice keeps one row per rate,
 * so its tax table reads true; an order or a quotation keeps one row per
 * charge (one of each charge per document), carrying the tax of all its shares.
 */
export function chargeRows(resolved: ResolvedCharge[], priced: PricedSaleCharge[], { split = false }: { split?: boolean } = {}) {
  return priced.flatMap((p, i) => {
    const r = resolved[i]
    const base = { chargeTypeId: r.chargeTypeId, taxTreatment: p.treatment, sortOrder: r.sortOrder, taxSnapshot: { ...r.config, parts: p.parts } as unknown as Prisma.InputJsonValue }
    if (split && p.parts.length > 1) {
      return p.parts.map((part) => ({ ...base, amount: part.amount, netAmount: part.net, gstRate: part.gstRate, cgst: part.cgst, sgst: part.sgst, igst: part.igst }))
    }
    return [{ ...base, amount: p.amount, netAmount: p.net, gstRate: p.gstRate, cgst: p.cgst, sgst: p.sgst, igst: p.igst }]
  })
}

/** Checks and prices a document's charges against its goods, and gives the rows to save (an invoice's charges). */
export async function priceSalesCharges(
  tx: Prisma.TransactionClient,
  input: ChargeInput[] | undefined,
  isIntraState: boolean,
  goods: SaleGoods[],
  opts: ChargeResolveOptions & { split?: boolean; treatmentByType?: Map<string, ChargeTaxTreatment> } = {},
) {
  const resolved = await resolveSaleCharges(tx, input, opts)
  const priced = resolved.map((c) => priceSaleCharge(c, goods, isIntraState))
  return chargeRows(resolved, priced, opts)
}

// The HSN summary lives in @ld-erp/shared (15 Dec 2026), so the preview before save builds it the same way.
export { chargeShares, foldChargesIntoHsn, type ChargeRow } from '@ld-erp/shared'

/** A saved charge row in the shape chargeShares reads. */
export function chargeRowOf(c: {
  taxSnapshot?: unknown
  chargeType: { name: string }
  gstRate: Prisma.Decimal | number
  amount: Prisma.Decimal | number
  /** Empty on a charge saved before charges had a treatment: GST was added on top, so its amount. */
  netAmount: Prisma.Decimal | number | null
  taxTreatment: ChargeTaxTreatment
  cgst: Prisma.Decimal | number
  sgst: Prisma.Decimal | number
  igst: Prisma.Decimal | number
}): ChargeRow {
  return {
    taxSnapshot: chargeSnapshot(c.taxSnapshot),
    name: chargeSnapshot(c.taxSnapshot)?.name ?? c.chargeType.name,
    gstRate: Number(c.gstRate),
    netAmount: Number(c.netAmount ?? c.amount),
    treatment: c.taxTreatment,
    cgst: Number(c.cgst),
    sgst: Number(c.sgst),
    igst: Number(c.igst),
  }
}
