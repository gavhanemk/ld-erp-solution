import type { ChargeTaxSnapshot, ChargeTaxTreatment } from './index'

/*
 * An invoice's HSN-wise tax summary, shared (15 Dec 2026) so the printed
 * invoice and the preview a form shows before it saves build it the same way.
 * Moved unchanged from the API's salesCharges service.
 */

export type TaxRow = { taxable: number; cgst: number; sgst: number; igst: number }
export type GoodsLine = TaxRow & { hsnCode: string | null; gstRate: number }
/** A saved charge row: its value without GST is what GST was worked out on, unless it carries none. */
export type ChargeRow = { taxSnapshot?: ChargeTaxSnapshot | null; name: string; gstRate: number; netAmount: number; treatment: ChargeTaxTreatment; cgst: number; sgst: number; igst: number }

/**
 * Where an invoice's charges sit in its HSN table. A charge taxed at the
 * goods' rate belongs to those goods' HSN codes, shared by their taxable
 * value; a charge at a rate no goods line carries (its own rate, or one billed
 * before 19 Oct 2026) keeps a row of its own, by name, marked `charge`. A
 * charge with no GST is outside the taxable value and has no place here. The
 * value is always the charge's value without GST, so a charge typed with GST
 * included adds its value, not its full figure.
 */
export function chargeShares(lines: GoodsLine[], charges: ChargeRow[]) {
  const out: Array<TaxRow & { key: string; hsn: string; rate: number; charge: boolean }> = []
  for (const c of charges) {
    if (c.treatment === 'NON_TAXABLE') continue
    if (c.taxSnapshot && !c.taxSnapshot.followsGoodsRate) {
      const hsn = c.taxSnapshot.hsnCode ?? c.name
      out.push({ key: `charge|${hsn}|${c.gstRate}|${c.taxSnapshot.taxCategory}`, hsn, rate: c.gstRate,
        taxable: c.netAmount, cgst: c.cgst, sgst: c.sgst, igst: c.igst, charge: true })
      continue
    }
    const goods = lines.filter((l) => l.gstRate === c.gstRate && l.taxable > 0)
    const base = goods.reduce((s, l) => s + l.taxable, 0)
    if (!(base > 0)) {
      out.push({ key: `charge|${c.name}|${c.gstRate}`, hsn: c.name, rate: c.gstRate, taxable: c.netAmount, cgst: c.cgst, sgst: c.sgst, igst: c.igst, charge: true })
      continue
    }
    for (const l of goods) {
      const share = l.taxable / base
      out.push({
        key: `${l.hsnCode ?? '—'}|${l.gstRate}`,
        hsn: l.hsnCode ?? '—',
        rate: l.gstRate,
        taxable: c.netAmount * share,
        cgst: c.cgst * share,
        sgst: c.sgst * share,
        igst: c.igst * share,
        charge: false,
      })
    }
  }
  return out
}

/** An invoice's HSN table: one row per HSN code and rate, its charges folded in (see chargeShares). */
export function foldChargesIntoHsn(lines: GoodsLine[], charges: ChargeRow[]) {
  const rows = new Map<string, TaxRow & { hsn: string; rate: number; charge: boolean }>()
  const add = (key: string, hsn: string, rate: number, v: TaxRow, charge: boolean) => {
    const r = rows.get(key) ?? { hsn, rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, charge }
    r.taxable += v.taxable
    r.cgst += v.cgst
    r.sgst += v.sgst
    r.igst += v.igst
    rows.set(key, r)
  }
  for (const l of lines) add(`${l.hsnCode ?? '—'}|${l.gstRate}`, l.hsnCode ?? '—', l.gstRate, l, false)
  for (const c of chargeShares(lines, charges)) add(c.key, c.hsn, c.rate, c, c.charge)
  return [...rows.values()]
}
