/**
 * A ZZTEST job worker to send challans to, for the check tools (Job Work Out
 * Phase 2, docs/15): a challan goes on an order — a Quick order here, for a
 * process from Masters → Processes — and only to the job worker's own store.
 * Found, or made the first time: the unit through the database as the other
 * checks make theirs, its "Job worker" switch, store and process through the
 * API. Demo only, like every tool that calls it.
 */
import { prisma } from '../packages/database/src/index'

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>

export async function zztestJobWorker(call: Call): Promise<{ jobWorkerId: string; storeId: string; operationId: string }> {
  const worker =
    (await prisma.supplier.findFirst({ where: { name: 'ZZTEST JW Unit A' }, select: { id: true, isJobWorker: true } })) ??
    (await prisma.supplier.create({ data: { code: 'ZZJW-A', name: 'ZZTEST JW Unit A', category: 'SERVICE', state: 'Maharashtra', stateCode: '27' }, select: { id: true, isJobWorker: true } }))
  if (!worker.isJobWorker) {
    const on = await call('PATCH', `/masters/suppliers/${worker.id}`, { isJobWorker: true })
    if (on.status >= 300) throw new Error(`Could not switch on ZZTEST JW Unit A as a job worker: ${on.status} ${on.body?.message}`)
  }
  let store = await prisma.warehouse.findFirst({ where: { jobWorkerId: worker.id, kind: 'JOB_WORK', isActive: true }, orderBy: { code: 'asc' }, select: { id: true } })
  if (!store) {
    const made = await call('POST', `/masters/suppliers/${worker.id}/job-work-store`, { distanceKm: 12 })
    if (made.status >= 300) throw new Error(`Could not make ZZTEST JW Unit A's store: ${made.status} ${made.body?.message}`)
    store = { id: made.body.data.id }
  }
  let process = await prisma.operation.findUnique({ where: { code: 'ZZJWEMB' }, select: { id: true } })
  if (!process) {
    const dept = await prisma.department.findFirstOrThrow({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true } })
    const made = await call('POST', '/masters/operations', { code: 'ZZJWEMB', name: 'ZZTEST Embroidery', departmentId: dept.id, jobWorkRate: 3, defaultExecution: 'OUTSOURCED', jobWorkMode: 'SAME_ITEM', isActive: true })
    if (made.status >= 300) throw new Error(`Could not make the ZZTEST Embroidery process: ${made.status} ${made.body?.message}`)
    process = { id: made.body.data.id }
  }
  return { jobWorkerId: worker.id, storeId: store.id, operationId: process.id }
}
