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

/**
 * The same material issued less floor returns, item by item for each order
 * and whose it is (ours, or a customer's on job work): quantity, and value at
 * the cost it left the store at.
 */
export async function materialIssuedByMoItem(
  tx: Db,
  moIds: string[],
): Promise<Array<{ moId: string; itemId: string; ownership: string; qty: number; value: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; itemId: string; ownership: string; qty: number; value: number }>>`
    SELECT mr."moId", s."itemId", s.ownership::text AS ownership, SUM(s."outQty" - s."inQty")::float8 AS qty, SUM((s."outQty" - s."inQty") * COALESCE(s."unitRate", 0))::float8 AS value
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId"
    WHERE s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED') AND mr."moId" IN (${Prisma.join(moIds)})
    GROUP BY mr."moId", s."itemId", s.ownership`
}

/**
 * Material issued on each order's requisitions, less floor returns, by kind:
 * FABRIC (filed under a Fabric category), PACKING (a Packing category, or an
 * item kept as packing material), TRIMS (everything else a garment takes —
 * thread, buttons, labels, interlining). Adds up to materialIssuedByMo.
 */
export async function materialIssuedByMoKind(tx: Db, moIds: string[]): Promise<Array<{ moId: string; kind: 'FABRIC' | 'TRIMS' | 'PACKING'; value: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; kind: 'FABRIC' | 'TRIMS' | 'PACKING'; value: number }>>`
    SELECT mr."moId",
      CASE
        WHEN c.name ILIKE '%fabric%' OR p.name ILIKE '%fabric%' THEN 'FABRIC'
        WHEN c.name ILIKE '%pack%' OR p.name ILIKE '%pack%' OR i.type::text = 'PACKING_MATERIAL' THEN 'PACKING'
        ELSE 'TRIMS'
      END AS kind,
      SUM((s."outQty" - s."inQty") * COALESCE(s."unitRate", 0))::float8 AS value
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId"
    JOIN ld_erp.items i ON i.id = s."itemId"
    LEFT JOIN ld_erp.item_categories c ON c.id = i."categoryId"
    LEFT JOIN ld_erp.item_categories p ON p.id = c."parentId"
    WHERE s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED') AND mr."moId" IN (${Prisma.join(moIds)})
    GROUP BY 1, 2`
}

/**
 * Job work on each order, before GST, job-work order by job-work order: the
 * job worker's bills where any are booked against its challans (the store
 * path), else the charges booked on its returns on the production floor
 * (pieces charged × rate) — never both, so a return later billed is not
 * counted twice. Cancelled bills and undone returns are left out.
 */
export async function jobWorkByMo(tx: Db, moIds: string[]): Promise<Array<{ moId: string; value: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; value: number }>>`
    WITH billed AS (
      SELECT o.id AS jwo, o."moId", SUM(pi."taxableAmount")::float8 AS v
      FROM ld_erp.purchase_invoices pi
      JOIN ld_erp.job_work_challans c ON c.id = pi."jobWorkChallanId"
      JOIN ld_erp.job_work_orders o ON o.id = c."orderId"
      WHERE o."moId" IN (${Prisma.join(moIds)}) AND pi.status::text <> 'CANCELLED'
      GROUP BY 1, 2
    ),
    floor AS (
      SELECT e."jobWorkOrderId" AS jwo, e."moId", SUM(COALESCE(e."chargeQty", 0) * COALESCE(e."chargeRate", 0))::float8 AS v
      FROM ld_erp.wip_events e
      WHERE e.type::text = 'VENDOR_RETURN' AND e."reversedAt" IS NULL AND e."jobWorkOrderId" IS NOT NULL AND e."moId" IN (${Prisma.join(moIds)})
      GROUP BY 1, 2
    )
    SELECT COALESCE(b."moId", f."moId") AS "moId",
      SUM(CASE WHEN COALESCE(b.v, 0) > 0 THEN b.v ELSE COALESCE(f.v, 0) END)::float8 AS value
    FROM billed b FULL OUTER JOIN floor f ON f.jwo = b.jwo
    GROUP BY 1`
}
