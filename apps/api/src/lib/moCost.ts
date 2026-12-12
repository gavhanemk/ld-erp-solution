import { Prisma } from '@prisma/client'

/**
 * What manufacturing orders actually cost so far, from the books as they are:
 * one place for the figures, so the WIP Reconciliation report and Style
 * Costing never disagree.
 */

type Db = Prisma.TransactionClient

/**
 * Material issued on each order's requisitions, at the cost it left the store
 * at, less what came back from the floor (and those returns cancelled).
 */
export async function materialIssuedByMo(tx: Db, moIds: string[]): Promise<Array<{ moId: string; value: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; value: number }>>`
    SELECT mr."moId", SUM((s."outQty" - s."inQty") * COALESCE(s."unitRate", 0))::float8 AS value
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId"
    WHERE s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED') AND mr."moId" IN (${Prisma.join(moIds)})
    GROUP BY mr."moId"`
}

/**
 * Job workers' processing bills for each order, before GST (the GST is input
 * credit, not cost): bills linked to a Job Work challan of a job-work order
 * made for the MO. Cancelled bills are left out.
 */
export async function jobWorkBilledByMo(tx: Db, moIds: string[]): Promise<Array<{ moId: string; value: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; value: number }>>`
    SELECT o."moId", SUM(pi."taxableAmount")::float8 AS value
    FROM ld_erp.purchase_invoices pi
    JOIN ld_erp.job_work_challans c ON c.id = pi."jobWorkChallanId"
    JOIN ld_erp.job_work_orders o ON o.id = c."orderId"
    WHERE o."moId" IN (${Prisma.join(moIds)}) AND pi.status::text <> 'CANCELLED'
    GROUP BY o."moId"`
}
