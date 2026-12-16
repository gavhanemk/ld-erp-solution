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

/** A fabric item kept in metres: its category (or the one above it) names fabric, and its unit is the metre. */
const FABRIC_IN_METRES = Prisma.sql`(
  (c.name ILIKE '%fabric%' OR p.name ILIKE '%fabric%')
  AND (u.symbol ILIKE 'm' OR u.symbol ILIKE 'mtr%' OR u.name ILIKE 'met%')
)`

/**
 * Material on each order's requisitions before and after the floor's returns
 * (the Style Costing register): the value issued, and the fabric kept in
 * metres — metres issued, and metres and value net of returns, for the rate
 * its waste and shortage are valued at.
 */
export async function materialFlowByMo(
  tx: Db,
  moIds: string[],
): Promise<Array<{ moId: string; issuedValue: number; fabricIssuedMtr: number; fabricNetMtr: number; fabricNetValue: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; issuedValue: number; fabricIssuedMtr: number; fabricNetMtr: number; fabricNetValue: number }>>`
    SELECT mr."moId",
      SUM(CASE WHEN s."referenceType" = 'MATERIAL_REQUISITION' THEN (s."outQty" - s."inQty") * COALESCE(s."unitRate", 0) ELSE 0 END)::float8 AS "issuedValue",
      SUM(CASE WHEN s."referenceType" = 'MATERIAL_REQUISITION' AND ${FABRIC_IN_METRES} THEN s."outQty" - s."inQty" ELSE 0 END)::float8 AS "fabricIssuedMtr",
      SUM(CASE WHEN ${FABRIC_IN_METRES} THEN s."outQty" - s."inQty" ELSE 0 END)::float8 AS "fabricNetMtr",
      SUM(CASE WHEN ${FABRIC_IN_METRES} THEN (s."outQty" - s."inQty") * COALESCE(s."unitRate", 0) ELSE 0 END)::float8 AS "fabricNetValue"
    FROM ld_erp.stock_ledger s
    JOIN ld_erp.material_requisitions mr ON mr.id = s."referenceId"
    JOIN ld_erp.items i ON i.id = s."itemId"
    LEFT JOIN ld_erp.item_categories c ON c.id = i."categoryId"
    LEFT JOIN ld_erp.item_categories p ON p.id = c."parentId"
    LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
    WHERE s."referenceType" IN ('MATERIAL_REQUISITION', 'MR_RETURN', 'MR_RETURN_CANCELLED') AND mr."moId" IN (${Prisma.join(moIds)})
    GROUP BY mr."moId"`
}

/**
 * Fabric through cutting on each order, in metres: what the lays used, what
 * was lost on them (a lay of scanned rolls counts its damage and shortage
 * there), the rolls' shortage on its own, and the pieces cut. Cancelled
 * cuttings, opening cut records (no lay was made) and fabric kept in another
 * unit are left out.
 */
export async function cuttingByMo(tx: Db, moIds: string[]): Promise<Array<{ moId: string; used: number; wastage: number; short: number; pieces: number }>> {
  if (!moIds.length) return []
  return tx.$queryRaw<Array<{ moId: string; used: number; wastage: number; short: number; pieces: number }>>`
    SELECT co."moId",
      SUM(COALESCE(co."fabricUsed", 0))::float8 AS used,
      SUM(COALESCE(co.wastage, 0))::float8 AS wastage,
      SUM(COALESCE(r.short, 0))::float8 AS short,
      SUM(co."actualPieces")::float8 AS pieces
    FROM ld_erp.cutting_orders co
    LEFT JOIN (SELECT "cuttingOrderId", SUM("shortQty") AS short FROM ld_erp.cutting_lay_rolls GROUP BY 1) r ON r."cuttingOrderId" = co.id
    LEFT JOIN ld_erp.items i ON i.id = co."fabricItemId"
    LEFT JOIN ld_erp.uom u ON u.id = i."uomId"
    WHERE co."moId" IN (${Prisma.join(moIds)}) AND co.status::text <> 'CANCELLED' AND NOT co."isOpening"
      AND (co."fabricItemId" IS NULL OR u.symbol ILIKE 'm' OR u.symbol ILIKE 'mtr%' OR u.name ILIKE 'met%')
    GROUP BY co."moId"`
}
