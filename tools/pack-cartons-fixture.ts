/**
 * Orders on the floor, ready to pack, for the Pack cartons browser check (barcodes Phase 3). Kept, not rolled back:
 * it refuses any database but the throwaway copy lderp_restore_cartons_test, which is dropped after the check — or,
 * with --owner-copy, the owner's local copy lderp_restore_live (asked for by the owner, 23 Dec 2026), and only on
 * this machine. Everything it makes is named ZZ… so it can be found and removed.
 *
 *   npx tsx ../../tools/pack-cartons-fixture.ts make <file.json> [--owner-copy] [--cartons]   (from apps/api)
 *
 * Two orders of a TE-TS-2601 colour of its own, each routed Cut → Final QC → Packing and released:
 *   own:     20 cut, 18 passed Final QC and in hand at Packing, 2 set aside as B-grade (our tags on);
 *   outside: 10 cut, all in hand at Packing, made under an outside brand (no tags).
 * With --cartons (the packing list browser check, barcodes Phase 4): the own order's cartons A (6), B (4) and C (2)
 * closed in the store, and one tag taken out of C, loose in the store.
 */
import { writeFileSync } from 'node:fs'

const DB = 'lderp_restore_cartons_test'
const OWNER_COPY = 'lderp_restore_live'

// So many grade A pieces from the order's bundles in turn (Pack cartons packs named bundles, 24 Dec 2026).
async function bundlesFor(tx: unknown, moId: string, qty: number) {
  const { packableBundles } = await import('../apps/api/src/services/floor.service')
  const bundles: Array<{ bundleId: string; qty: number }> = []
  let need = qty
  for (const b of await packableBundles(tx as Parameters<typeof packableBundles>[0], moId)) {
    const take = Math.min(need, b.a)
    if (take <= 0) continue
    bundles.push({ bundleId: b.bundleId, qty: take })
    need -= take
  }
  return bundles
}

async function main() {
  const [mode, file] = process.argv.slice(2)
  if (mode !== 'make' || !file) throw new Error('Usage: pack-cartons-fixture.ts make <file.json> [--owner-copy]')
  // Only a database on this machine.
  for (const n of ['DATABASE_URL', 'DIRECT_URL']) {
    const u = process.env[n]
    if (u && !['localhost', '127.0.0.1'].includes(new URL(u).hostname)) throw new Error(`Refusing to run: ${n} is not on this machine.`)
  }
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  const allowed = process.argv.includes('--owner-copy') ? [DB, OWNER_COPY] : [DB, 'lderp_restore_pickercartons_test']
  if (!allowed.includes(db)) throw new Error(`Refusing to run: ${db} is not ${allowed.join(' or ')}.`)
  const { createMo, createMoSchema, releaseMo } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const floor = await import('../apps/api/src/services/floor.service')
  const { createCutting, cuttingSchema } = await import('../apps/api/src/services/cutting.service')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { approvedBom } = await import('./testBom')

  const style = await prisma.style.findUniqueOrThrow({ where: { code: 'TE-TS-2601' }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const template = await prisma.item.findFirstOrThrow({ where: { styleId: style.id, type: 'FINISHED_GOOD', isActive: true }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
  const brand = await prisma.brand.findFirstOrThrow({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const outside = await prisma.brand.findFirstOrThrow({ where: { isActive: true, type: 'CUSTOM' }, select: { id: true, name: true } })
  const customer = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirstOrThrow({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null, kind: 'GENERAL' }, select: { id: true, name: true } })
  const fabric = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, orderBy: { code: 'asc' }, select: { id: true } })
  const S1 = style.sizeGroup!.sizes[0]
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  const out = await prisma.$transaction(
    async (tx) => {
      // Loss reasons are left as they are: the 2 rejected pieces take one when the copy has them.
      const reason = await tx.lossReason.findFirst({ where: { isActive: true, appliesTo: { in: ['PIECES', 'BOTH'] } }, select: { id: true } })
      const ops = new Map((await tx.operation.findMany({ select: { id: true, code: true, kind: true, departmentId: true } })).map((o) => [o.code, o]))
      const op = (c: string) => ops.get(c)!
      const routing = await tx.routing.create({
        data: {
          code: `ZZ-RPF-${stamp}`,
          name: `ZZ-RPF-${stamp}`,
          styleId: style.id,
          steps: { create: ['OP-CUT', 'OP-FINQC', 'OP-PKG'].map((c, i) => ({ sequence: i + 1, operationId: op(c).id, departmentId: op(c).departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: op(c).kind === 'QC' })) },
        },
      })

      const order = async (name: string, cut: number, rejected: number, outsideBrandId: string | null) => {
        const colour = `ZZ Pack ${name} ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: colour } } })
        await approvedBom(tx, style.id, colour)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGP-${name}-${stamp}`, name: `Pack test shirt ${name}`, type: 'FINISHED_GOOD', categoryId: template.categoryId, uomId: template.uomId, styleId: style.id, color: colour, standardRate: 250, hsnCode: template.hsnCode ?? '6205', taxRateId: template.taxRateId },
          select: { id: true, code: true },
        })
        const { header, lines } = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, ...(outsideBrandId ? { outsideBrandId } : {}), customerPORef: `ZZPF-${name}-${stamp}`, lines: [{ itemId: fg.id, color: colour, totalQty: cut, unitPrice: 300, sizes: [{ sizeId: S1.id, qty: cut }] }] }),
        )
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-PFSO-${name}-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S1.id, qty: cut }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [CUT, FQC, PKG] = (await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })).map((x) => x.id)
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRP-${name}-${stamp}`, moId: mo.id, departmentId: op('OP-CUT').departmentId!, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 10, sizes: [{ sizeId: S1.id, qty: cut }], bundleSize: 10 }), user.id)
        const at = async (stepId: string, bucket: string) =>
          (await balancesOf(tx, mo.id)).filter((r) => r.stepId === stepId && r.bucket === bucket && !r.vendorId && r.qty > 0).map((r) => ({ bundleId: r.bundleId, qty: r.qty }))
        const send = async (fromStepId: string, ls: Array<{ bundleId: string; qty: number }>) => {
          const { transfer } = await floor.dispatch(tx, mo.id, floor.dispatchSchema.parse({ fromStepId, lines: ls }), user.id)
          if (transfer.status !== 'RECEIVED') {
            const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
            await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
        }
        await send(CUT, await at(CUT, 'DONE'))
        const fqcIn = await at(FQC, 'WIP')
        await floor.recordWork(
          tx,
          mo.id,
          FQC,
          floor.workSchema.parse({
            lines: fqcIn.map((r, i) => ({ bundleId: r.bundleId, done: r.qty - (i === 0 ? rejected : 0), rejected: i === 0 ? rejected : 0, ...(i === 0 && rejected && reason ? { rejectedReasonId: reason.id } : {}) })),
            reason: 'shade',
          }),
          user.id,
        )
        if (rejected) await floor.decide(tx, mo.id, FQC, floor.decideSchema.parse({ from: 'REJECTED', to: 'B_GRADE', lines: [{ bundleId: fqcIn[0].bundleId, qty: rejected }], reason: 'shade, sell as seconds' }), { userId: user.id, mayApprove: true })
        await send(FQC, await at(FQC, 'DONE'))
        if (outsideBrandId) await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { outsideBrandId, tagGarments: false } })
        const card = await tx.jobCard.findFirstOrThrow({ where: { moId: mo.id }, select: { id: true } })
        return { soId: so.id, soNumber: so.soNumber, moId: mo.id, moNumber: mo.moNumber, itemId: fg.id, itemCode: fg.code, jobCardId: card.id, packStepId: PKG }
      }

      return { own: await order('OWN', 20, 2, null), outside: { ...(await order('OUT', 10, 0, outside.id)), brand: outside.name } }
    },
    { timeout: 180_000, maxWait: 20_000 },
  )
  // The own order's cartons, for the packing list check.
  let packed: Record<string, unknown> = {}
  if (process.argv.includes('--cartons')) {
    const { closeCarton } = await import('../apps/api/src/services/fgCartonPack.service')
    const { takeOut } = await import('../apps/api/src/services/fgCarton.service')
    packed = await prisma.$transaction(
      async (tx) => {
        const box = async (qty: number) => {
          const c = (await closeCarton(tx, { moId: out.own.moId, warehouseId: store.id, grade: 'A', bundles: await bundlesFor(tx, out.own.moId, qty) }, user.id)) as { cartonId: string; code: string }
          return { id: c.cartonId, code: c.code }
        }
        const A = await box(6)
        const B = await box(4)
        const C = await box(2)
        const loose = await tx.garment.findFirstOrThrow({ where: { cartonId: C.id }, orderBy: { code: 'asc' }, select: { id: true, code: true } })
        await takeOut(tx, C.id, { garmentCodes: [loose.code] }, user.id)
        const bTags = await tx.garment.findMany({ where: { cartonId: B.id }, orderBy: { code: 'asc' }, select: { code: true } })
        return { cartons: { A, B, C }, looseTag: loose, bTags: bTags.map((t) => t.code) }
      },
      { timeout: 120_000, maxWait: 20_000 },
    )
  }
  const fx = { at: new Date().toISOString(), size: S1.code, storeId: store.id, store: store.name, ...out, ...packed }
  writeFileSync(file, JSON.stringify(fx, null, 2))
  console.log(`made ${out.own.moNumber} (own) and ${out.outside.moNumber} (${out.outside.brand}) → ${file}`)
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
