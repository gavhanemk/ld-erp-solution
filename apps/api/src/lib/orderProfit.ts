/**
 * A sales order's profit before GST (16 Dec 2026, the owner: profit per order):
 * expected — its value less the BOM estimate of its MOs — and so far — what is
 * invoiced, less credit notes, less what its MOs have actually cost. The MO
 * figures are Production → Style Costing's, one row per MO. Kept apart from
 * the route so the sums can be checked on their own.
 */
export interface ProfitMo {
  moNumber: string
  status: string
  estimate: number | null | undefined
  actual: number | null | undefined
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function orderProfit(orderValue: number, invoiced: number, mos: ProfitMo[]) {
  const estimate = round2(mos.reduce((s, r) => s + Number(r.estimate ?? 0), 0))
  const actual = round2(mos.reduce((s, r) => s + Number(r.actual ?? 0), 0))
  return {
    orderValue: round2(orderValue),
    estimate,
    // With no MO there is no cost to set against the order yet.
    expectedProfit: mos.length ? round2(orderValue - estimate) : null,
    invoiced: round2(invoiced),
    actual,
    profitSoFar: invoiced > 0 && mos.length ? round2(invoiced - actual) : null,
    mos: mos.map((r) => ({ moNumber: r.moNumber, status: r.status, estimate: Number(r.estimate ?? 0), actual: Number(r.actual ?? 0) })),
  }
}
