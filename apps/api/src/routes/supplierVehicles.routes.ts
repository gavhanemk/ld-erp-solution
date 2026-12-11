import { Router } from 'express'
import { prisma } from '@ld-erp/database'
import { requirePermission } from '../middleware/auth'
import { vehiclesOf } from '../services/supplierVehicles.service'

/**
 * A supplier's vehicles, for the Vehicle number box on Receive goods (owner,
 * 10 Dec 2026). Mounted at /api/purchase/supplier-vehicles, ahead of the
 * catch-all purchase router; the same right as reading goods receipts.
 * Vehicles are kept by the receipt save itself (supplierVehicles.service).
 */
const router = Router()

router.get('/:supplierId', requirePermission('purchase', 'view'), async (req, res) => {
  res.json({ data: await vehiclesOf(prisma, req.params.supplierId) })
})

export default router
