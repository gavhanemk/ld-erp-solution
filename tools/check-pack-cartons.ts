/**
 * Cartons and Pack cartons (barcodes Phase 3, 23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-
 * packing-design.md §7.3, §8, §16): six-digit carton codes, pieces sealed by what is still inside for every owner,
 * cartons closed at the Packing step (receipt, tags, carton), undone, emptied and moved.
 *
 *   npx tsx tools/check-pack-cartons.ts --pure      the codes alone, no database
 *
 * Without --pure, on the test copy lderp_restore_thread_test only, after the migration 20261223180000, inside one
 * transaction that always throws, so nothing is kept. From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_restore_thread_test?schema=ld_erp" \
 *   DIRECT_URL="$DATABASE_URL" npx tsx ../../tools/check-pack-cartons.ts
 */
import { cartonCodeCandidates } from '../apps/api/src/services/fgCarton.service'

let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  // Pack cartons picks named bundles (24 Dec 2026, the owner): a bundle that cannot go in says why.
  const packMod = await import('../apps/api/src/services/fgCartonPack.service').catch(() => null)
  type Why = { code: string; a: number; b: number; floor: number; floorAt: string | null; packedIn: string[]; cancelled: boolean }
  const why = (packMod as { packRefusal?: (b: Why, grade: 'A' | 'B') => string | null } | null)?.packRefusal
  const base: Why = { code: 'LDCM-2627-MO0018-B002', a: 0, b: 0, floor: 0, floorAt: null, packedIn: [], cancelled: false }
  const w = (b: Partial<Why>, grade: 'A' | 'B') => (why ? why({ ...base, ...b }, grade) : 'not written yet')
  check('refusal: a bundle with grade A pieces ready, packed as A → none', w({ a: 6 }, 'A') === null, w({ a: 6 }, 'A'))
  check('refusal: cancelled → says cancelled', /cancelled/i.test(w({ cancelled: true, a: 6 }, 'A') ?? ''), w({ cancelled: true, a: 6 }, 'A'))
  check('refusal: only B-grade left, in a grade A carton → other grade, says switch to Grade B', /grade b/i.test(w({ b: 2 }, 'A') ?? ''), w({ b: 2 }, 'A'))
  check('refusal: no B-grade pieces, in a grade B carton → other grade', /b-grade/i.test(w({ a: 6 }, 'B') ?? ''), w({ a: 6 }, 'B'))
  check('refusal: nothing left, packed in two cartons → fully packed, naming both cartons', /packed/i.test(w({ packedIn: ['CT-000012', 'CT-000013'] }, 'A') ?? '') && (w({ packedIn: ['CT-000012', 'CT-000013'] }, 'A') ?? '').includes('CT-000012, CT-000013'), w({ packedIn: ['CT-000012', 'CT-000013'] }, 'A'))
  check('refusal: pieces waiting for a decision (damaged) → says so, not "not finished"', /waiting for a decision/i.test(w({ floor: 1, floorAt: 'Packing', floorBucket: 'DAMAGED' } as never, 'A') ?? '') && !/not finished/i.test(w({ floor: 1, floorAt: 'Packing', floorBucket: 'DAMAGED' } as never, 'A') ?? ''), w({ floor: 1, floorAt: 'Packing', floorBucket: 'DAMAGED' } as never, 'A'))
  check('refusal: pieces on the way → says on the way', /on the way/i.test(w({ floor: 4, floorAt: 'Packing', floorBucket: 'TRANSIT' } as never, 'A') ?? ''), w({ floor: 4, floorAt: 'Packing', floorBucket: 'TRANSIT' } as never, 'A'))
  check('refusal: fully packed into stock without a carton → says so, naming the receipt', /fully packed/i.test(w({ packedLoose: ['FGR-2627-0002'] } as never, 'A') ?? '') && (w({ packedLoose: ['FGR-2627-0002'] } as never, 'A') ?? '').includes('FGR-2627-0002'), w({ packedLoose: ['FGR-2627-0002'] } as never, 'A'))
  check('refusal: pieces still on the floor → not finished, naming where and how many', /not finished/i.test(w({ floor: 10, floorAt: 'Final QC' }, 'A') ?? '') && (w({ floor: 10, floorAt: 'Final QC' }, 'A') ?? '').includes('10 pcs') && (w({ floor: 10, floorAt: 'Final QC' }, 'A') ?? '').includes('Final QC'), w({ floor: 10, floorAt: 'Final QC' }, 'A'))
  const oldShape = (packMod as { closeCartonSchema?: { safeParse: (x: unknown) => { success: boolean } } } | null)?.closeCartonSchema?.safeParse({ moId: 'm', warehouseId: 'w', lines: [{ itemId: 'i', sizeId: 's', grade: 'A', qty: 2 }] })
  check('every piece from a named bundle: a carton by item and size alone (no bundles) is refused', oldShape?.success === false, oldShape)
  const named = (packMod as { closeCartonSchema?: { safeParse: (x: unknown) => { success: boolean } } } | null)?.closeCartonSchema?.safeParse({ moId: 'm', warehouseId: 'w', grade: 'A', bundles: [{ bundleId: 'b', qty: 2 }], addedHow: { b: 'TYPED' }, packedById: 'e' })
  check('a carton of named bundles, with how each was added and who packed it, is accepted', named?.success === true, named)

  const old = cartonCodeCandidates('CT-0045')
  check("cartonCodeCandidates: CT-0045 → the six-digit form first, then the old forms", JSON.stringify(old) === JSON.stringify(['CT-000045', 'CT-0045', 'CT-45']), old)
  const big = cartonCodeCandidates('ct 1234567')
  check('cartonCodeCandidates: past six digits the number is kept whole', big[0] === 'CT-1234567', big)

  // Track & Trace: a carton packed, then pieces taken out, then moved.
  const mod = await import('../apps/api/src/services/cartonSteps').catch(() => null)
  type In = { code: string; createdAt: Date; by: string | null; pieces: number; packedAtStep: boolean; moves: Array<{ kind: 'TAKE_OUT' | 'MOVE'; at: Date; by: string | null; pieces: number; to: string | null }> }
  const steps = (mod as { cartonSteps?: (c: In[]) => Array<{ phase: string; title: string; detail?: string | null }> } | null)?.cartonSteps
  const at = (t: string) => new Date(`2026-12-23T${t}Z`)
  const made =
    steps?.([
      {
        code: 'CT-000045',
        createdAt: at('10:00:00'),
        by: 'Asha',
        pieces: 24,
        packedAtStep: true,
        moves: [
          { kind: 'TAKE_OUT', at: at('11:00:00'), by: 'Ravi', pieces: 2, to: 'Finished Goods' },
          { kind: 'MOVE', at: at('12:00:00'), by: 'Ravi', pieces: 22, to: 'Dispatch Bay' },
        ],
      },
    ]) ?? []
  check(
    'cartonSteps: packed, pieces taken out, moved → three steps on the store part of the journey',
    made.length === 3 &&
      made.every((x) => x.phase === 'store') &&
      made[0].title === 'Carton CT-000045 packed' && /^24 pcs/.test(made[0].detail ?? '') &&
      made[1].title === 'Pieces taken out of CT-000045' && made[1].detail === '2 pcs, loose in Finished Goods' &&
      made[2].title === 'CT-000045 moved to Dispatch Bay' && made[2].detail === '22 pcs',
    made,
  )
}

const ROLLBACK = new Error('ROLLBACK')
const STYLE = 'TE-TS-2601'

/** The refusal's code and message, or 'not refused'. */
async function refusal(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run()
    return { message: 'not refused' }
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message }
  }
}

/** Database checks, on the test copy only, in one transaction that always throws. */
async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_thread_test' && db !== 'lderp_restore_picker_test') {
    console.error(`Refusing to run: ${db} is not the test copy.`)
    process.exitCode = 2
    return
  }
  const { createMo, createMoSchema } = await import('../apps/api/src/routes/production.routes')
  const { createSalesOrderSchema, prepareOrder } = await import('../apps/api/src/routes/sales.routes')
  const { createFgReceipt, createSchema: fgSchema } = await import('../apps/api/src/routes/finishedGoods.routes')
  const cartons = await import('../apps/api/src/services/fgCarton.service')
  const { recordMovement } = await import('../apps/api/src/services/stock.service')
  const { releaseMo } = await import('../apps/api/src/routes/production.routes')
  const floor = await import('../apps/api/src/services/floor.service')
  // Stickers scanned before each send, as on the floor (Step 1 of the after-cutting work): this check is not about stickers.
  const { dispatchScanned } = await import('./testStickers')
  const { createCutting, cuttingSchema } = await import('../apps/api/src/services/cutting.service')
  const { applyRouting } = await import('../apps/api/src/services/route.service')
  const { balancesOf } = await import('../apps/api/src/services/wip.service')
  const { approvedBom } = await import('./testBom')
  // Loaded here, so the checks that need it fail one by one while it is missing.
  const pack = await import('../apps/api/src/services/fgCartonPack.service').catch((e: Error) => {
    console.log(`(fgCartonPack.service not loaded: ${e.message.split('\n')[0]})`)
    return null
  })
  const missing = async (..._args: unknown[]): Promise<never> => {
    throw Object.assign(new Error('not written yet'), { code: 'MISSING' })
  }

  const style = await prisma.style.findUnique({ where: { code: STYLE }, include: { sizeGroup: { include: { sizes: { orderBy: { sequence: 'asc' } } } } } })
  const item = await prisma.item.findFirst({
    where: { styleId: style?.id ?? '', type: 'FINISHED_GOOD', isActive: true, variants: { none: {} }, color: { not: null } },
    select: { id: true, code: true, color: true },
    orderBy: { code: 'asc' },
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, isDefault: true }, select: { id: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true } })
  const user = await prisma.user.findFirst({ where: { role: { name: { in: ['Super Admin', 'Admin'] } } }, select: { id: true } })
  const company = await prisma.warehouse.findFirst({ select: { companyId: true } })
  if (!style?.sizeGroup || style.sizeGroup.sizes.length < 2 || !item || !brand || !customer || !user || !company) throw new Error(`test data missing for ${STYLE}`)
  const [S1] = style.sizeGroup.sizes
  const before = await prisma.fgCarton.count()
  const stamp = Date.now().toString(36).slice(-5).toUpperCase()

  try {
    await prisma.$transaction(
      async (tx) => {
        const storeA = await tx.warehouse.create({ data: { name: `ZZTEST carton store A ${stamp}`, code: `ZZCA-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true, name: true } })
        const storeB = await tx.warehouse.create({ data: { name: `ZZTEST carton store B ${stamp}`, code: `ZZCB-${stamp}`, kind: 'FINISHED_GOODS', companyId: company.companyId }, select: { id: true, name: true } })

        const code = await cartons.nextCartonCode(tx)
        check(`nextCartonCode: CT- and six digits (${code})`, /^CT-\d{6,}$/.test(code), code)

        // ── Task 2: a job-work order's goods (the customer's), packed in the store ──
        const { header, lines } = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, isJobWork: true, customerPORef: `ZZPC-${stamp}`, lines: [{ itemId: item.id, color: item.color, totalQty: 10, unitPrice: 50, sizes: [{ sizeId: S1.id, qty: 10 }] }] }),
        )
        const jwSo = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-PCSO-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const jwMo = await createMo(tx, createMoSchema.parse({ soId: jwSo.id, release: true, lines: [{ soLineId: jwSo.lines[0].id, sizes: [{ sizeId: S1.id, qty: 10 }] }] }), user.id)
        await createFgReceipt(tx, fgSchema.parse({ warehouseId: storeA.id, soId: jwSo.id, moId: jwMo.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 10 }] }), user.id)
        const owner = { ownership: 'CUSTOMER_OWNED' as const, ownerCustomerId: customer.id }
        const packed = await cartons
          .packCarton(tx, { warehouseId: storeA.id, soId: jwSo.id, lines: [{ itemId: item.id, sizeId: S1.id, qty: 6 }] }, user.id)
          .catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const jwCarton = 'carton' in packed ? await tx.fgCarton.findUnique({ where: { id: packed.carton.id }, select: { id: true, code: true, ownership: true, ownerCustomerId: true, lines: { select: { id: true } } } }) : null
        check(
          `store packing of customer goods: 6 of ${customer.name}'s ${item.code} (job work) → a carton of their goods`,
          jwCarton?.ownership === 'CUSTOMER_OWNED' && jwCarton.ownerCustomerId === customer.id,
          jwCarton ?? packed,
        )
        const out = (qty: number) =>
          recordMovement(tx, { itemId: item.id, warehouseId: storeA.id, sizeId: S1.id, grade: 'A', ...owner, transactionType: 'ADJUSTMENT', direction: 'OUT', qty, referenceType: 'ZZTEST', referenceId: `zz-${stamp}` })
        const five = await refusal(() => out(5))
        check(`customer goods sealed: taking 5 of their pieces out of the store by hand → refused PACKED_IN_CARTONS (only 4 loose)`, five.code === 'PACKED_IN_CARTONS', five)
        const four = await refusal(() => out(4))
        check('customer goods sealed: taking the 4 loose ones → goes through', four.message === 'not refused', four)
        if (jwCarton) {
          await tx.fgCartonLine.update({ where: { id: jwCarton.lines[0].id }, data: { outQty: 2 } })
          const spots = await (cartons.packedBySpot as (...a: unknown[]) => Promise<Map<string, number>>)(tx, [item.id], undefined, owner)
          const inside = spots.get(`${item.id}|${storeA.id}|${S1.id}|A`)
          check('inside only: 6 packed, 2 taken out → 4 counted as sealed', inside === 4, Object.fromEntries(spots))
          await tx.fgCartonLine.update({ where: { id: jwCarton.lines[0].id }, data: { outQty: 0 } })
        }

        // ── Task 3: an own-brand order on the floor, Cut → Final QC → Packing: 20 cut, 18 passed, 2 set aside as B ──
        // A refused call runs inside a savepoint and is rolled back to it, as its own request's transaction would be.
        const refuses = async (run: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refused')
          try {
            await run()
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT refused')
            return { message: 'not refused' } as { code?: string; message: string }
          } catch (e) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refused')
            return { code: (e as { code?: string }).code, message: (e as Error).message }
          }
        }
        await tx.lossReason.updateMany({ data: { isActive: false } })
        const ops = new Map((await tx.operation.findMany({ select: { id: true, code: true, kind: true, departmentId: true } })).map((o) => [o.code, o]))
        const op = (c: string) => ops.get(c)!
        const template = await tx.item.findUniqueOrThrow({ where: { id: item.id }, select: { categoryId: true, uomId: true, hsnCode: true, taxRateId: true } })
        const colour = `ZZ Carton ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: colour } } })
        await approvedBom(tx, style.id, colour)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGC-${stamp}`, name: 'Carton test shirt', type: 'FINISHED_GOOD', categoryId: template.categoryId, uomId: template.uomId, styleId: style.id, color: colour, standardRate: 250, hsnCode: template.hsnCode ?? '6205', taxRateId: template.taxRateId },
          select: { id: true, code: true },
        })
        const own = await prepareOrder(
          tx,
          createSalesOrderSchema.parse({ customerId: customer.id, brandId: brand.id, customerPORef: `ZZPC2-${stamp}`, lines: [{ itemId: fg.id, color: colour, totalQty: 20, unitPrice: 300, sizes: [{ sizeId: S1.id, qty: 20 }] }] }),
        )
        const so = await tx.salesOrder.create({ data: { ...own.header, soNumber: `ZZ-PCSO2-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: own.lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RPC-${stamp}`,
            name: `ZZ-RPC-${stamp}`,
            styleId: style.id,
            steps: { create: ['OP-CUT', 'OP-FINQC', 'OP-PKG'].map((c, i) => ({ sequence: i + 1, operationId: op(c).id, departmentId: op(c).departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: op(c).kind === 'QC' })) },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S1.id, qty: 20 }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [CUT, FQC] = (await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })).map((x) => x.id)
        const fabric = await tx.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' }, orderBy: { code: 'asc' }, select: { id: true } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRC-${stamp}`, moId: mo.id, departmentId: op('OP-CUT').departmentId!, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: storeA.id }] } },
        })
        await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 10, sizes: [{ sizeId: S1.id, qty: 20 }], bundleSize: 10 }), user.id)
        const at = async (stepId: string, bucket: string) =>
          (await balancesOf(tx, mo.id)).filter((r) => r.stepId === stepId && r.bucket === bucket && !r.vendorId && r.qty > 0).map((r) => ({ bundleId: r.bundleId, qty: r.qty }))
        const send = async (fromStepId: string, lines: Array<{ bundleId: string; qty: number }>) => {
          const { transfer } = await dispatchScanned(tx, mo.id, floor.dispatchSchema.parse({ fromStepId, lines }), user.id)
          if (transfer.status !== 'RECEIVED') {
            const tl = await tx.processTransferLine.findMany({ where: { transferId: transfer.id } })
            await floor.receive(tx, transfer.id, floor.receiveSchema.parse({ lines: tl.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
          }
        }
        await send(CUT, await at(CUT, 'DONE'))
        const fqcIn = await at(FQC, 'WIP')
        await floor.recordWork(tx, mo.id, FQC, floor.workSchema.parse({ lines: fqcIn.map((r, i) => ({ bundleId: r.bundleId, done: r.qty - (i === 0 ? 2 : 0), rejected: i === 0 ? 2 : 0 })), reason: 'shade' }), user.id)
        await floor.decide(tx, mo.id, FQC, floor.decideSchema.parse({ from: 'REJECTED', to: 'B_GRADE', lines: [{ bundleId: fqcIn[0].bundleId, qty: 2 }], reason: 'shade, sell as seconds' }), { userId: user.id, mayApprove: true })
        await send(FQC, await at(FQC, 'DONE'))

        const readyToPack = ((floor as { readyToPack?: unknown }).readyToPack ?? missing) as (db: unknown, moId: string) => Promise<Array<{ sizes: Array<{ sizeId: string; a: number; b: number }> }>>
        const sizeReady = async () => {
          const r = await readyToPack(tx, mo.id).catch(() => [])
          return r.flatMap((l) => l.sizes).find((z) => z.sizeId === S1.id) ?? { a: -1, b: -1 }
        }
        const r0 = await sizeReady()
        check(`ready: ${fg.code} size ${S1.code} has 18 grade A and 2 grade B ready to pack`, r0.a === 18 && r0.b === 2, r0)

        type Closed = { cartonId: string; code: string; fgrNumber: string; tagIds: string[]; position: number }
        const close = ((pack as { closeCarton?: unknown } | null)?.closeCarton ?? missing) as (tx: unknown, input: unknown, userId: string) => Promise<Closed>
        const undo = ((pack as { undoCarton?: unknown } | null)?.undoCarton ?? missing) as (tx: unknown, cartonId: string, reason: string, userId: string) => Promise<{ code: string; fgrNumber: string }>
        type Packable = { bundleId: string; code: string; bundleNo: number; sizeId: string | null; size: string | null; colour: string; a: number; b: number; floor: number; floorAt: string | null; packedIn: string[]; cancelled: boolean }
        const packable = ((floor as { packableBundles?: unknown }).packableBundles ?? missing) as (db: unknown, moId: string) => Promise<Packable[]>
        const bundlesNow = async () => (await packable(tx, mo.id).catch(() => [] as Packable[])).sort((x, y) => x.bundleNo - y.bundleNo)
        // So many pieces of one grade from the order's bundles in turn; anything past what they hold goes on the last.
        const carton = async (lines: Array<{ grade: 'A' | 'B'; qty: number }>) => {
          const grade = lines[0].grade
          let need = lines.reduce((t, l) => t + l.qty, 0)
          const list = (await bundlesNow()).filter((b) => (grade === 'B' ? b.b : b.a) > 0)
          const bundles: Array<{ bundleId: string; qty: number }> = []
          for (const b of list) {
            if (need <= 0) break
            const take = Math.min(need, grade === 'B' ? b.b : b.a)
            bundles.push({ bundleId: b.bundleId, qty: take })
            need -= take
          }
          if (need > 0 && bundles.length) bundles[bundles.length - 1].qty += need
          return { moId: mo.id, warehouseId: storeA.id, grade, bundles }
        }
        const counts = async () => ({ cartons: await tx.fgCarton.count({ where: { moId: mo.id } }), receipts: await tx.finishedGoodsReceipt.count({ where: { moId: mo.id, cancelledAt: null } }) })

        // ── Named bundles (24 Dec 2026, the owner: "every packed piece must come from a named bundle") ──
        const all = await bundlesNow()
        // Which bundle took the 2 B-grade pieces follows the floor's row order: B1 is the one that did, B2 the other.
        const B1 = all.find((b) => b.b > 0) ?? all[0]
        const B2 = all.find((b) => b !== B1) ?? all[1]
        check(
          `bundles: ${B1?.code} 8 A + 2 B and ${B2?.code} 10 A, each its size ${S1.code}, colour and nothing left on the floor`,
          all.length === 2 && B1.a === 8 && B1.b === 2 && B2.a === 10 && B2.b === 0 && all.every((b) => b.sizeId === S1.id && b.size === S1.code && !!b.colour && b.floor === 0 && !b.cancelled),
          all,
        )
        const dept = op('OP-PKG').departmentId!
        const packer = await tx.employee.create({ data: { employeeCode: `ZZEMP-${stamp}`, name: `ZZTEST Packer ${stamp}`, departmentId: dept, joinDate: new Date() }, select: { id: true, name: true } })
        const named = B2
          ? await close(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'A', bundles: [{ bundleId: B2.bundleId, qty: 4 }], addedHow: { [B2.bundleId]: 'TYPED' }, packedById: packer.id }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          : { error: 'no bundle' }
        const afterNamed = await bundlesNow()
        check(
          `named bundle: 4 of ${B2?.code} → a carton of 4; ${B2?.code} has 6 left for the next carton, ${B1?.code} untouched (8)`,
          'cartonId' in named && afterNamed.find((b) => b.bundleId === B2?.bundleId)?.a === 6 && afterNamed.find((b) => b.bundleId === B1?.bundleId)?.a === 8,
          { named, afterNamed },
        )
        const packEvent = 'cartonId' in named ? await tx.wipEvent.findFirst({ where: { type: 'PACK', fgReceipt: { fgrNumber: named.fgrNumber } }, select: { addedHow: true, personName: true } }) : null
        check(`its history: ${B2?.code} saved as Typed, and packed by ${packer.name} (Masters → Employees)`, !!B2 && (packEvent?.addedHow as Record<string, string> | null)?.[B2.bundleId] === 'TYPED' && packEvent?.personName === packer.name, packEvent)
        check(`its bundle: ${B2?.code} now names the carton it went into`, 'cartonId' in named && !!afterNamed.find((b) => b.bundleId === B2?.bundleId)?.packedIn.includes(named.code), afterNamed.find((b) => b.bundleId === B2?.bundleId))
        if ('cartonId' in named) await undo(tx, named.cartonId, 'named-bundle check', user.id)
        const over = B2 ? await refuses(() => close(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'A', bundles: [{ bundleId: B2.bundleId, qty: 11 }] }, user.id)) : { message: 'no bundle' }
        check(`over a bundle: 11 of ${B2?.code}'s 10 → refused NOT_READY, naming the bundle and its 10`, over.code === 'NOT_READY' && !!B2 && over.message.includes(B2.code) && over.message.includes('10'), over)
        const otherGrade = B2 ? await refuses(() => close(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'B', bundles: [{ bundleId: B2.bundleId, qty: 1 }] }, user.id)) : { message: 'no bundle' }
        check(`other grade: ${B2?.code} (no B-grade pieces) in a grade B carton → refused, saying so`, otherGrade.code === 'NOT_READY' && /b-grade/i.test(otherGrade.message), otherGrade)
        const stranger = await tx.productionBundle.findFirst({ where: { moId: { not: mo.id } }, select: { id: true, code: true } })
        if (stranger) {
          const wrong = await refuses(() => close(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'A', bundles: [{ bundleId: stranger.id, qty: 1 }] }, user.id))
          check(`other order: ${stranger.code} in this order's carton → refused NOT_ON_ORDER, naming it`, wrong.code === 'NOT_ON_ORDER' && wrong.message.includes(stranger.code), wrong)
        } else console.log('  (skipped: no other bundle on this copy)')
        const twice = B1 ? await close(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'A', bundles: [{ bundleId: B1.bundleId, qty: 1 }, { bundleId: B1.bundleId, qty: 2 }] }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no bundle' }
        const twiceCarton = 'cartonId' in twice ? await tx.fgCarton.findUnique({ where: { id: twice.cartonId }, select: { lines: { select: { qty: true } } } }) : null
        check(`the same bundle twice (1 + 2 of ${B1?.code}) → added up, a carton of 3`, (twiceCarton?.lines.reduce((t, l) => t + l.qty, 0) ?? 0) === 3, { twice, twiceCarton })
        if ('cartonId' in twice) await undo(tx, twice.cartonId, 'same-bundle check', user.id)

        // Put into stock without a carton: the same named bundles, no carton.
        const intoStock = ((pack as { intoStock?: unknown } | null)?.intoStock ?? missing) as (tx: unknown, input: unknown, userId: string) => Promise<{ fgrNumber: string; receiptId: string; pieces: number }>
        const cartonsBefore = await tx.fgCarton.count({ where: { moId: mo.id } })
        const loose = B1 ? await intoStock(tx, { moId: mo.id, warehouseId: storeA.id, grade: 'A', bundles: [{ bundleId: B1.bundleId, qty: 2 }], addedHow: { [B1.bundleId]: 'SCANNED' }, scanned: true }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no bundle' }
        const afterLoose = await bundlesNow()
        check(
          `into stock without a carton: 2 of ${B1?.code} → a receipt of 2, no carton made, ${B1?.code} down to 6`,
          'fgrNumber' in loose && loose.pieces === 2 && (await tx.fgCarton.count({ where: { moId: mo.id } })) === cartonsBefore && afterLoose.find((b) => b.bundleId === B1?.bundleId)?.a === 6,
          { loose, afterLoose },
        )
        if ('receiptId' in loose) {
          const { cancelFgReceipt } = await import('../apps/api/src/routes/finishedGoods.routes')
          await cancelFgReceipt(tx, loose.receiptId, 'into-stock check', user.id)
        }
        const restored = await sizeReady()
        check('after the named-bundle checks: back to 18 grade A and 2 grade B', restored.a === 18 && restored.b === 2, restored)


        const c1 = await close(tx, await carton([{ grade: 'A', qty: 6 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const made = 'cartonId' in c1 ? await tx.fgCarton.findUnique({ where: { id: c1.cartonId }, select: { packedAtStep: true, fgReceiptId: true, moId: true, garments: { select: { status: true, grade: true } } } }) : null
        check(
          'close: 6 grade A → carton CT-+6 digits, packed at the step, its receipt made, 6 tags sealed in it, carton 1 of the order',
          'cartonId' in c1 && /^CT-\d{6,}$/.test(c1.code) && !!made?.packedAtStep && !!made.fgReceiptId && made.moId === mo.id && made.garments.length === 6 && made.garments.every((g) => g.status === 'PACKED') && c1.tagIds.length === 6 && c1.position === 1,
          { c1, made },
        )
        check('close: ready grade A down to 12', (await sizeReady()).a === 12, await sizeReady())
        const before13 = await counts()
        const tooMany = await refuses(async () => close(tx, await carton([{ grade: 'A', qty: 13 }]), user.id))
        check('more than ready: 13 grade A → refused NOT_READY, naming the bundle; no carton or receipt made', tooMany.code === 'NOT_READY' && /-B\d{3}/.test(tooMany.message) && JSON.stringify(await counts()) === JSON.stringify(before13), tooMany)
        const cb = await close(tx, await carton([{ grade: 'B', qty: 2 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const bCarton = 'cartonId' in cb ? await tx.fgCarton.findUnique({ where: { id: cb.cartonId }, select: { lines: { select: { grade: true } }, garments: { select: { grade: true } } } }) : null
        check('grade B carton: 2 B → its line is grade B and its 2 tags are marked B', !!bCarton && bCarton.lines.every((l) => l.grade === 'B') && bCarton.garments.length === 2 && bCarton.garments.every((g) => g.grade === 'B'), cb)

        const outside = await tx.brand.findFirst({ where: { isActive: true, type: 'CUSTOM' }, select: { id: true, name: true } })
        if (outside) {
          await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { outsideBrandId: outside.id, tagGarments: false } })
          const cc = await close(tx, await carton([{ grade: 'A', qty: 1 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          check(`customer-brand order (${outside.name}): a carton closes with no tags and nothing asked`, 'cartonId' in cc && cc.tagIds.length === 0, cc)
        } else console.log('  (skipped: no outside brand on this copy)')
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { outsideBrandId: null, tagGarments: false } })
        const ct = await close(tx, await carton([{ grade: 'A', qty: 1 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        check('tags off: an own-brand order with "Tag garments" off → a carton closes with no tags', 'cartonId' in ct && ct.tagIds.length === 0, ct)
        await tx.manufacturingOrder.update({ where: { id: mo.id }, data: { tagGarments: true } })

        const readyBefore = (await sizeReady()).a
        const undone = 'cartonId' in c1 ? await undo(tx, c1.cartonId, 'packed in the wrong carton', user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no carton' }
        const tagsAfter = 'cartonId' in c1 ? await tx.garment.findMany({ where: { id: { in: c1.tagIds } }, select: { status: true } }) : []
        const receiptAfter = 'cartonId' in c1 ? await tx.finishedGoodsReceipt.findFirst({ where: { fgrNumber: c1.fgrNumber }, select: { cancelledAt: true } }) : null
        check(
          'undo: the first carton → its 6 tags withdrawn, its receipt cancelled, the carton gone, 6 back ready to pack',
          'code' in undone && tagsAfter.length === 6 && tagsAfter.every((g) => g.status === 'VOID') && !!receiptAfter?.cancelledAt && 'cartonId' in c1 && !(await tx.fgCarton.findUnique({ where: { id: c1.cartonId } })) && (await sizeReady()).a === readyBefore + 6,
          { undone, tagsAfter, receiptAfter },
        )

        // ── Task 4: pieces taken out, cartons moved ──
        type Out = { code: string; out: number; inside: number; status: string }
        const takeOut = ((cartons as { takeOut?: unknown }).takeOut ?? missing) as (tx: unknown, id: string, input: unknown, userId: string) => Promise<Out>
        const moveCarton = ((cartons as { moveCarton?: unknown }).moveCarton ?? missing) as (tx: unknown, id: string, input: unknown, userId: string) => Promise<{ pieces: number }>
        const c2 = await close(tx, await carton([{ grade: 'A', qty: 6 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        const tags2 = 'cartonId' in c2 ? await tx.garment.findMany({ where: { cartonId: c2.cartonId }, select: { id: true, code: true }, orderBy: { code: 'asc' } }) : []
        const sealedA = async () => (await cartons.packedBySpot(tx, [fg.id])).get(`${fg.id}|${storeA.id}|${S1.id}|A`) ?? 0
        const sealedBefore = await sealedA()
        const byTag = 'cartonId' in c2 ? await takeOut(tx, c2.cartonId, { garmentCodes: tags2.slice(0, 2).map((t) => t.code.toLowerCase()) }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` })) : { error: 'no carton' }
        const freed = await tx.garment.findMany({ where: { id: { in: tags2.slice(0, 2).map((t) => t.id) } }, select: { status: true, cartonId: true } })
        check(
          'take out by tag: 2 of a 6-tag carton scanned (small letters) → out 2, inside 4, Open; the 2 tags loose in store; 2 fewer sealed',
          'inside' in byTag && byTag.out === 2 && byTag.inside === 4 && byTag.status === 'OPEN' && freed.every((g) => g.status === 'IN_STOCK' && g.cartonId === null) && (await sealedA()) === sealedBefore - 2,
          { byTag, freed },
        )
        const typed = 'cartonId' in c2 ? await refuses(() => takeOut(tx, c2.cartonId, { lines: [{ itemId: fg.id, sizeId: S1.id, grade: 'A', qty: 1 }] }, user.id)) : { message: 'no carton' }
        check('typed on a tagged carton → refused SCAN_TAGS', typed.code === 'SCAN_TAGS', typed)
        const bTag = 'cartonId' in cb ? (await tx.garment.findFirst({ where: { cartonId: cb.cartonId }, select: { code: true } }))?.code : undefined
        const elsewhere = 'cartonId' in c2 && bTag ? await refuses(() => takeOut(tx, c2.cartonId, { garmentCodes: [bTag] }, user.id)) : { message: 'no tag' }
        check('tag from elsewhere: a tag of the B carton scanned out of this one → refused NOT_IN_CARTON, naming it', elsewhere.code === 'NOT_IN_CARTON' && !!bTag && elsewhere.message.includes(bTag), elsewhere)

        if (jwCarton) {
          const byQty = await takeOut(tx, jwCarton.id, { lines: [{ itemId: item.id, sizeId: S1.id, grade: 'A', qty: 2 }] }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          check("take out by quantity: 2 of the customer's 6 → Open, inside 4", 'inside' in byQty && byQty.inside === 4 && byQty.status === 'OPEN', byQty)
          const bal = async (warehouseId: string) => (await tx.stockLedger.aggregate({ where: { itemId: item.id, warehouseId, sizeId: S1.id, ...owner }, _sum: { inQty: true, outQty: true } }))
          const qtyAt = async (warehouseId: string) => {
            const b = await bal(warehouseId)
            return Number(b._sum.inQty ?? 0) - Number(b._sum.outQty ?? 0)
          }
          const aBefore = await qtyAt(storeA.id)
          const moved = await moveCarton(tx, jwCarton.id, { toWarehouseId: storeB.id, note: 'to the dispatch bay' }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          const there = await tx.fgCarton.findUnique({ where: { id: jwCarton.id }, select: { warehouseId: true, _count: { select: { moves: true } } } })
          check(
            "move partly emptied: the customer's carton to store B → its 4 inside move, the 2 taken out stay in A, the carton is in B with a MOVE on file",
            'pieces' in moved && moved.pieces === 4 && (await qtyAt(storeB.id)) === 4 && (await qtyAt(storeA.id)) === aBefore - 4 && there?.warehouseId === storeB.id && (there?._count.moves ?? 0) >= 2,
            { moved, there, a: await qtyAt(storeA.id), b: await qtyAt(storeB.id) },
          )
          const outAtB = await refuses(() => recordMovement(tx, { itemId: item.id, warehouseId: storeB.id, sizeId: S1.id, grade: 'A', ...owner, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: 1, referenceType: 'ZZTEST', referenceId: `zz2-${stamp}` }))
          check('move partly emptied: at store B its 4 are still sealed → taking 1 by hand refused PACKED_IN_CARTONS', outAtB.code === 'PACKED_IN_CARTONS', outAtB)
          const same = await refuses(() => moveCarton(tx, jwCarton.id, { toWarehouseId: storeB.id }, user.id))
          check('move refused: to the store it is in → SAME_STORE', same.code === 'SAME_STORE', same)
          const rest = await takeOut(tx, jwCarton.id, { lines: [{ itemId: item.id, sizeId: S1.id, grade: 'A', qty: 4 }] }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          check('empty: the last 4 taken out → Empty', 'status' in rest && rest.status === 'EMPTY' && rest.inside === 0, rest)
          const emptyMove = await refuses(() => moveCarton(tx, jwCarton.id, { toWarehouseId: storeA.id }, user.id))
          check('empty: moving an empty carton → refused EMPTY_CARTON', emptyMove.code === 'EMPTY_CARTON', emptyMove)
          const undoStore = await refuses(() => undo(tx, jwCarton.id, 'mistake', user.id))
          check('undo refused: a store carton (no receipt) → NOT_FROM_STEP', undoStore.code === 'NOT_FROM_STEP', undoStore)
        }
        const undoMoved = 'cartonId' in c2 ? await refuses(() => undo(tx, c2.cartonId, 'mistake', user.id)) : { message: 'no carton' }
        check('undo refused: the step carton with 2 taken out → CARTON_MOVED_ON, saying what to do instead', undoMoved.code === 'CARTON_MOVED_ON' && /instead/.test(undoMoved.message), undoMoved)

        // ── Task 5: what scanning that carton shows ──
        if ('cartonId' in c2) {
          const contentsOf = ((cartons as { cartonContents?: unknown }).cartonContents ?? missing) as (db: unknown, id: string) => Promise<{ totals: { packed: number; out: number; inside: number } }>
          const contents = await contentsOf(tx, c2.cartonId).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          check('contents: packed 6, taken out 2, inside 4', 'totals' in contents && contents.totals.packed === 6 && contents.totals.out === 2 && contents.totals.inside === 4, contents)
          const { findSticker } = await import('../apps/api/src/services/sticker/lookup')
          const card = await findSticker(tx, c2.code)
          check(`scan ${c2.code}: "Open, pieces taken out", 4 inside`, card?.kind === 'CARTON' && card.status === 'Open, pieces taken out' && card.left?.qty === 4, card)
          const old = `CT-${String(Number(c2.code.slice(3))).padStart(4, '0')}`
          check(`scan ${old} (the four-digit form): the same carton`, (await findSticker(tx, old))?.id === c2.cartonId)
        }
        // ── Final review fixes: a sealed tag can't be sent or written off by itself; a carton's receipt is undone
        //    with the carton; a carton of tags dispatched sends its tags ──
        const sealedTag = 'cartonId' in c2 ? (await tx.garment.findFirst({ where: { cartonId: c2.cartonId, status: 'PACKED' }, select: { code: true } }))?.code : undefined
        const moves = await import('../apps/api/src/services/garmentMove.service')
        if (sealedTag) {
          const onChallan = await refuses(() => moves.addToChallan(tx, { soId: so.id, code: sealedTag }, user.id))
          check(`sealed tag: ${sealedTag} scanned onto a challan by itself → refused, saying it is sealed in carton ${'code' in c2 ? c2.code : ''}`, 'code' in c2 && onChallan.message.includes(`sealed in carton ${c2.code}`), onChallan)
          const scrap = await refuses(() => moves.requestScrap(tx, { codes: [sealedTag], reason: 'torn at the seam' }, user.id))
          check(`sealed tag: ${sealedTag} written off by itself → refused, saying it is sealed in carton ${'code' in c2 ? c2.code : ''}`, scrap.code === 'CANNOT_SCRAP' && 'code' in c2 && scrap.message.includes(`sealed in carton ${c2.code}`), scrap)
        }
        const c3 = await close(tx, await carton([{ grade: 'A', qty: 2 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        if ('cartonId' in c3) {
          const { cancelFgReceipt } = await import('../apps/api/src/routes/finishedGoods.routes')
          const rid = (await tx.fgCarton.findUniqueOrThrow({ where: { id: c3.cartonId }, select: { fgReceiptId: true } })).fgReceiptId!
          const cancel = await refuses(() => cancelFgReceipt(tx, rid, 'booked twice', user.id))
          check(`a carton's receipt: cancelling ${c3.fgrNumber} on the Finished Goods page while ${c3.code} holds its pieces → refused, pointing to Undo carton`, cancel.code === 'IN_A_CARTON' && cancel.message.includes(c3.code) && /undo/i.test(cancel.message), cancel)
          const loaded = await cartons.addCartonToChallan(tx, { soId: so.id, code: c3.code }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          const dcId = (await tx.fgCarton.findUniqueOrThrow({ where: { id: c3.cartonId }, select: { dcId: true } })).dcId
          if (dcId) {
            const { cartonsAfterDispatch } = await import('../apps/api/src/services/fgCartonHooks.service')
            await cartonsAfterDispatch(tx, dcId)
            const sent = await tx.garment.findMany({ where: { id: { in: c3.tagIds } }, select: { status: true, dcId: true } })
            check(`a carton of tags dispatched: ${c3.code}'s 2 tags go with it (dispatched on its challan)`, sent.length === 2 && sent.every((g) => g.status === 'DISPATCHED' && g.dcId === dcId), sent)
          } else check('a carton of tags dispatched: loaded on a challan first', false, loaded)
        } else check('a carton of tags dispatched: closed first', false, c3)

        // Phase 3 review: a part-emptied carton of tags moved to another store.
        const c4 = await close(tx, await carton([{ grade: 'A', qty: 2 }]), user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
        if ('cartonId' in c4 && c4.tagIds.length === 2) {
          const tags4 = await tx.garment.findMany({ where: { cartonId: c4.cartonId }, select: { id: true, code: true }, orderBy: { code: 'asc' } })
          await takeOut(tx, c4.cartonId, { garmentCodes: [tags4[0].code] }, user.id)
          const moved4 = await moveCarton(tx, c4.cartonId, { toWarehouseId: storeB.id }, user.id).catch((e: Error & { code?: string }) => ({ error: `${e.code}: ${e.message}` }))
          const after4 = await tx.garment.findMany({ where: { id: { in: tags4.map((t) => t.id) } }, select: { id: true, warehouseId: true, status: true, events: { where: { type: 'TRANSFERRED' }, select: { referenceNumber: true } } } })
          const inside4 = after4.find((g) => g.id === tags4[1].id)
          const loose4 = after4.find((g) => g.id === tags4[0].id)
          check(
            `move with tags: ${c4.code} with 1 of its 2 tags taken out → the tag inside goes to store B and its history says it moved in ${c4.code}; the loose one stays in A`,
            'pieces' in moved4 && moved4.pieces === 1 && inside4?.warehouseId === storeB.id && inside4.events.some((e) => e.referenceNumber === c4.code) && loose4?.warehouseId === storeA.id && loose4.events.length === 0,
            { moved4, after4 },
          )
          const moveRows = await tx.stockLedger.findMany({ where: { referenceType: 'FG_CARTON_MOVE' }, orderBy: { createdAt: 'desc' }, take: 2, select: { id: true } })
          const { movementDocs } = await import('../apps/api/src/services/movementDocs.service')
          const docs = await movementDocs(moveRows.map((r) => r.id), tx)
          check(`move in the stock ledger: both rows name ${c4.code} as their document and the other store as the party`, moveRows.length === 2 && moveRows.every((r) => (docs.get(r.id)?.doc ?? '').includes(c4.code) && docs.get(r.id)?.partyKind === 'store'), [...docs.values()])
        } else check('move with tags: a carton of 2 tags closed first', false, c4)

        // Today's "Open" stays as it is, and now frees the carton's tags too.
        if ('cartonId' in cb) {
          await cartons.openCarton(tx, cb.cartonId, 'checking the seconds')
          const opened = await tx.fgCarton.findUnique({ where: { id: cb.cartonId }, select: { status: true, lines: { select: { qty: true, outQty: true } }, garments: { select: { id: true } } } })
          const loose = await tx.garment.findMany({ where: { fgReceiptId: { not: undefined }, grade: 'B', moId: mo.id }, select: { status: true, cartonId: true } })
          check(
            "Open (today's action): the B carton → Opened, every piece counted out, its 2 tags loose in store",
            opened?.status === 'OPENED' && opened.lines.every((l) => l.outQty === l.qty) && opened.garments.length === 0 && loose.length === 2 && loose.every((g) => g.status === 'IN_STOCK' && g.cartonId === null),
            { opened, loose },
          )
        }
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  const after = await prisma.fgCarton.count()
  check('Nothing kept: no carton left on the copy', after === before, { before, after })
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (!process.exitCode) process.exitCode = fail ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
