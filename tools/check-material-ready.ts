/**
 * Material ready by stage (26 Dec 2026, docs/superpowers/specs/2026-12-26-material-ready-by-stage-design.md).
 *
 *   npx tsx tools/check-material-ready.ts --pure      the rules alone, no database
 *
 * Without --pure, on the production test copy lderp_restore_production only, inside one transaction that always
 * throws, so nothing is kept. From apps/api, with DATABASE_URL set to that copy.
 */
let pass = 0
let fail = 0
const check = (label: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}

async function pure() {
  const shared = (await import('../packages/shared/src/index')) as Record<string, unknown>
  type Step = { operationId: string; departmentId: string; sequence: number; name: string }
  const options = shared.bomStageOptions as ((steps: Step[], departmentId: string | null) => Array<{ operationId: string; name: string }>) | undefined
  const pick = shared.bomStageFor as ((o: Array<{ operationId: string; name: string }>, chosen: string | null) => { operationId: string | null; chosen: boolean; last: boolean }) | undefined
  if (!options || !pick) {
    check('bomStageOptions and bomStageFor are in the shared package', false, 'not written yet')
    return
  }
  const route: Step[] = [
    { operationId: 'cut', departmentId: 'd-cut', sequence: 1, name: 'Cutting' },
    { operationId: 'sti', departmentId: 'd-sti', sequence: 3, name: 'Stitching' },
    { operationId: 'fus', departmentId: 'd-fus', sequence: 2, name: 'Fusing' },
    { operationId: 'pkg', departmentId: 'd-pack', sequence: 8, name: 'Packing' },
    { operationId: 'fqc', departmentId: 'd-pack', sequence: 7, name: 'Final QC' },
  ]
  const sti = pick(options(route, 'd-sti'), null)
  check('a department with one stage: filled in (Stitching), not "the last"', sti.operationId === 'sti' && !sti.chosen && !sti.last, sti)
  const pack = options(route, 'd-pack')
  check('a department with two stages: both offered, in route order (Final QC, Packing)', pack.map((o) => o.name).join(',') === 'Final QC,Packing', pack)
  const none = pick(pack, null)
  check('… none chosen: the department\'s last stage (Packing), said as the last', none.operationId === 'pkg' && none.last && !none.chosen, none)
  const fqc = pick(pack, 'fqc')
  check('… Final QC chosen: Final QC', fqc.operationId === 'fqc' && fqc.chosen && !fqc.last, fqc)
  const stray = pick(pack, 'sti')
  check('… a chosen stage of another department: back to the last (Packing)', stray.operationId === 'pkg' && stray.last, stray)
  const nodept = pick(options(route, null), null)
  check('no department: no stage', nodept.operationId === null, nodept)
  const off = pick(options(route, 'd-kaj'), null)
  check('a department not on the routing: no stage', off.operationId === null, off)
}

type Tx = import('@prisma/client').Prisma.TransactionClient

/** Each case in its own savepoint, so the next starts from MO0001 as it is. */
async function scenario(tx: Tx, name: string, run: () => Promise<void>) {
  await tx.$executeRawUnsafe(`SAVEPOINT sp_${name}`)
  try {
    await run()
  } finally {
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT sp_${name}`)
  }
}

/** The ready figure (Task 3), on MO0001: Stitching's four items on MR-2627-0003 and Packing's two on MR-2627-0004, none issued. */
async function readyChecks(tx: Tx, moId: string, bomId: string) {
  const { materialReady, shortWords } = await import('../apps/api/src/services/materialReady.service')
  const floor = await import('../apps/api/src/services/floor.service')
  const user = await tx.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const stage = (r: Awaited<ReturnType<typeof materialReady>>, name: string) => r.stages.find((s) => s.name === name)!
  const item = (p: { items: Array<{ code: string }> }, code: string) => p.items.find((i) => i.code === code) as Awaited<ReturnType<typeof materialReady>>['stages'][number]['inHouse']['items'][number] | undefined
  const mr3 = await tx.materialRequisition.findFirstOrThrow({ where: { mrNumber: 'MR-2627-0003' }, include: { lines: { include: { item: true } } } })
  const issueAll = async (except?: { code: string; qty: number }) => {
    for (const l of mr3.lines) await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { issuedQty: except && l.item.code === except.code ? except.qty : l.requestedQty } })
  }

  const now = await materialReady(tx, moId)
  const sti = stage(now, 'Stitching')
  check('MO0001 now: Stitching ready for 0 of 240 pcs, its 4 items short', sti.kind === 'CHECKED' && sti.inHouse.of === 240 && sti.inHouse.readyFor === 0 && sti.inHouse.short.length === 4, { of: sti.inHouse.of, readyFor: sti.inHouse.readyFor, short: sti.inHouse.short.map((i) => i.code) })
  const b18 = item(sti.inHouse, 'BUT-001/18L-WT')
  check('… Button 18L: 9 per piece, 2,160 needed, nothing issued, on MR-2627-0003', b18?.perPiece === 9 && b18.needed === 2160 && b18.issued === 0 && b18.mrNumbers.join() === 'MR-2627-0003', b18)
  const pack = stage(now, 'Packing')
  check('… Packing ready for 0 of 240: Poly bag and Supporter short', pack.inHouse.readyFor === 0 && pack.inHouse.short.map((i) => i.code).sort().join() === 'PAC-001,PAC-002', pack.inHouse.short.map((i) => i.code))
  check('… Final QC (also the Packing department): no material needed — the items go to the department\'s last stage', stage(now, 'Final QC').kind === 'NONE', stage(now, 'Final QC').kind)
  check('… Cutting: fabric by rolls, not counted', stage(now, 'Cutting').kind === 'BY_ROLLS')
  check('… Fusing, Kaj Button, Washing, Finishing: no material needed', ['Fusing', 'Kaj Button', 'Washing', 'Finishing'].every((s) => stage(now, s).kind === 'NONE'))
  check('… every BOM item has a stage on the route', now.noStage.length === 0, now.noStage)

  await scenario(tx, 'full', async () => {
    await issueAll()
    const r = stage(await materialReady(tx, moId), 'Stitching')
    check('MR-2627-0003 issued in full: Stitching ready for 240 of 240 pcs, nothing short', r.inHouse.readyFor === 240 && r.inHouse.short.length === 0, { readyFor: r.inHouse.readyFor, short: r.inHouse.short.map((i) => i.code) })
  })
  await scenario(tx, 'part', async () => {
    await issueAll({ code: 'RAW-001', qty: 60 })
    const r = stage(await materialReady(tx, moId), 'Stitching')
    check('only 60 wash care issued: ready for 60 of 240 pcs', r.inHouse.readyFor === 60, r.inHouse.readyFor)
    check('… "Wash care issued for 60 pcs only."', /^wash care issued for 60 pcs only\.$/i.test(shortWords(r.inHouse.short)), shortWords(r.inHouse.short))
  })
  await scenario(tx, 'colour', async () => {
    await issueAll({ code: 'RAW-001', qty: 60 })
    await tx.bOMLine.updateMany({ where: { bomId, componentItem: { code: 'RAW-001' } }, data: { colors: ['WHITE'] } })
    const r = stage(await materialReady(tx, moId), 'Stitching')
    const w = item(r.inHouse, 'RAW-001')
    check('wash care for White only: needed for White\'s 120 pcs; 60 issued covers 60 of them; ready for 180 of 240', w?.forPieces === 120 && w.needed === 120 && w.covers === 60 && r.inHouse.readyFor === 180, { w, readyFor: r.inHouse.readyFor })
  })
  await scenario(tx, 'size', async () => {
    const line = await tx.bOMLine.findFirstOrThrow({ where: { bomId, componentItem: { code: 'TRI-015' } }, select: { id: true } })
    const s48 = await tx.size.findFirstOrThrow({ where: { code: '48', moLineSizes: { some: { moLine: { moId } } } } as never, select: { id: true } })
    await tx.bOMLineSize.create({ data: { bomLineId: line.id, sizeId: s48.id, qtyPerUnit: 1, effectiveQty: 1 } })
    const p = item(stage(await materialReady(tx, moId), 'Stitching').inHouse, 'TRI-015')
    check('placket patti 1 m for size 48, 0.75 m for the rest: 185 m needed (220 × 0.75 + 20 × 1)', p?.needed === 185, p?.needed)
  })
  await scenario(tx, 'reversed', async () => {
    await issueAll()
    const card = await tx.processTransfer.findFirstOrThrow({ where: { transferNumber: 'FUS/2627-MO0001/01' }, include: { lines: true } })
    const first = card.lines[0]
    await floor.receive(tx, card.id, floor.receiveSchema.parse({ lines: [{ lineId: first.id, qty: first.dispatchedQty }] }), user.id, { mayApprove: true })
    const sti2 = (await tx.mOStep.findFirstOrThrow({ where: { moId, name: 'Stitching' }, select: { id: true } })).id
    const out = await floor.recordWork(tx, moId, sti2, floor.workSchema.parse({ lines: [{ bundleId: first.bundleId, done: 15 }] }), user.id)
    const used = item(stage(await materialReady(tx, moId), 'Stitching').inHouse, 'BUT-001/18L-WT')?.used
    await tx.wipEvent.update({ where: { id: out.event!.id }, data: { reversedAt: new Date() } })
    const after = item(stage(await materialReady(tx, moId), 'Stitching').inHouse, 'BUT-001/18L-WT')?.used
    check('15 pcs stitched use 135 buttons (9 each); that work undone, they use none', used === 135 && after === 0, { used, after })
  })
  await scenario(tx, 'brought', async () => {
    await issueAll({ code: 'RAW-001', qty: 0 })
    await tx.bOMLine.updateMany({ where: { bomId, componentItem: { code: 'RAW-001' } }, data: { mustIssue: false } })
    const r = stage(await materialReady(tx, moId), 'Stitching')
    check('wash care "brought by the contractor": listed, never short; Stitching ready for 240', !!item(r.inHouse, 'RAW-001') && !r.inHouse.short.length && r.inHouse.readyFor === 240, { readyFor: r.inHouse.readyFor, short: r.inHouse.short.map((i) => i.code) })
  })
  await scenario(tx, 'nostage', async () => {
    await tx.bOMLine.updateMany({ where: { bomId, componentItem: { code: 'TRI-015' } }, data: { departmentId: null } })
    const r = await materialReady(tx, moId)
    check('placket patti with no department: under "no stage on this order\'s route", not at Stitching', r.noStage.some((i) => i.code === 'TRI-015') && !item(stage(r, 'Stitching').inHouse, 'TRI-015'), r.noStage)
  })
  await scenario(tx, 'outside', async () => {
    // 1,000 buttons issued to Stitching; the card taken back and the 120 pcs sent to an outside unit with 600 of them.
    const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, include: { steps: true } })
    const fusing = mo.steps.find((s) => s.name === 'Fusing')!
    const stitching = mo.steps.find((s) => s.name === 'Stitching')!
    const card = await tx.processTransfer.findFirstOrThrow({ where: { transferNumber: 'FUS/2627-MO0001/01' }, include: { lines: true } })
    const lines = card.lines.map((l) => ({ bundleId: l.bundleId, qty: l.dispatchedQty }))
    const moLineId = (await tx.productionBundle.findUniqueOrThrow({ where: { id: lines[0].bundleId } })).moLineId
    const button = mr3.lines.find((l) => l.item.code === 'BUT-001/18L-WT')!
    await tx.materialRequisitionLine.update({ where: { id: button.id }, data: { issuedQty: 1000 } })
    await floor.cancelTransfer(tx, card.id, 'Going to an outside unit instead (check)', user.id)
    const unit = await tx.supplier.findFirstOrThrow({ where: { isActive: true } as never, select: { id: true } })
    await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
    await tx.mOStep.update({ where: { id: stitching.id }, data: { ratePerPiece: 12 } })
    await tx.floorChallanValue.create({ data: { moLineId, fromStepId: fusing.id, valuePerPiece: 410, askedById: user.id, approvedById: user.id, approvedAt: new Date(), note: 'check' } as never })
    await floor.dispatch(tx, moId, floor.dispatchSchema.parse({ fromStepId: fusing.id, toStepId: stitching.id, vendorId: unit.id, lines, trims: [{ mrLineId: button.id, qty: 600, suggested: 1080 }] }), user.id)
    const r = stage(await materialReady(tx, moId), 'Stitching')
    const inB = item(r.inHouse, 'BUT-001/18L-WT')
    const u = r.units.find((x) => x.vendorId === unit.id)
    const uB = u && item(u, 'BUT-001/18L-WT')
    check('600 buttons given to the unit with its card: 400 left in-house (1,000 − 600), shown as given out', inB?.ready === 400 && inB.givenOut === 600, inB)
    check('… and 600 with the unit, for its 120 pcs (covering 66 of them); never counted twice', u?.of === 120 && uB?.ready === 600 && uB.covers === 66 && (inB?.ready ?? 0) + (uB?.ready ?? 0) === 1000, { of: u?.of, uB })
    check('… in-house now plans the 120 pcs not sent out', r.inHouse.of === 120, r.inHouse.of)
  })
}

/** Recording work (Task 4) at MO0001's Stitching, and an outside unit's return. */
async function workChecks(tx: Tx, moId: string) {
  const floor = await import('../apps/api/src/services/floor.service')
  const mat = (await import('../apps/api/src/services/materialReady.service')) as Record<string, unknown>
  const openPending = mat.openPending as (db: unknown, moId: string) => Promise<Array<{ itemName: string }>>
  const sync = mat.syncMaterialPending as ((tx: unknown, moId: string) => Promise<number>) | undefined
  const user = await tx.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const mo = await tx.manufacturingOrder.findUniqueOrThrow({ where: { id: moId }, include: { steps: true } })
  const stitching = mo.steps.find((s) => s.name === 'Stitching')!
  const fusing = mo.steps.find((s) => s.name === 'Fusing')!
  const card = await tx.processTransfer.findFirstOrThrow({ where: { transferNumber: 'FUS/2627-MO0001/01' }, include: { lines: true } })
  const mr3 = await tx.materialRequisition.findFirstOrThrow({ where: { mrNumber: 'MR-2627-0003' }, include: { lines: { include: { item: true } } } })
  const issue = async (qty: (code: string, asked: number) => number) => {
    for (const l of mr3.lines) await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { issuedQty: qty(l.item.code, Number(l.requestedQty)) } })
  }
  const b001 = card.lines[0]
  const receiveB001 = () => floor.receive(tx, card.id, floor.receiveSchema.parse({ lines: [{ lineId: b001.id, qty: b001.dispatchedQty }] }), user.id, { mayApprove: true })
  const work = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}, mayApprove = false) =>
    (floor.recordWork as (...a: unknown[]) => Promise<{ event?: { id: string } }>)(tx, moId, stitching.id, floor.workSchema.parse({ lines, ...extra }), user.id, { mayApprove })
  const tried = async (run: () => Promise<unknown>) => {
    await tx.$executeRawUnsafe('SAVEPOINT sp_try')
    try {
      await run()
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_try')
      return { code: 'SAVED', message: '', data: null as unknown }
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_try')
      return { code: (e as { code?: string }).code ?? 'ERR', message: (e as Error).message, data: (e as { data?: unknown }).data ?? null }
    }
  }
  const stockRows = () => tx.stockLedger.count()

  await scenario(tx, 'refused', async () => {
    await receiveB001()
    const before = await stockRows()
    const r = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }]))
    check('nothing issued: 15 stitched is refused MATERIAL_SHORT', r.code === 'MATERIAL_SHORT', r)
    check('… naming all four items "issued for 0 pcs only" and MR-2627-0003', (r.message.match(/issued for 0 pcs only/g) ?? []).length === 4 && /MR-2627-0003/.test(r.message) && /a production manager can allow it/.test(r.message), r.message)
    check('… and telling the screen this person may not allow it', (r.data as { mayAllow?: boolean } | null)?.mayAllow === false, r.data)
    const noRight = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }], { materialReason: 'Trims taken from the counter' }))
    check('a reason from someone without production approval: refused NEEDS_APPROVAL', noRight.code === 'NEEDS_APPROVAL', noRight)
    const allowed = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }], { materialReason: 'Trims taken from the counter' }, true))
    const open = allowed.code === 'SAVED' ? await openPending(tx, moId) : []
    check('a production manager allows it with a reason: saved, 4 items Material pending', allowed.code === 'SAVED' && open.length === 4, { allowed, open: open.map((o) => o.itemName) })
    check('… and recording work moved no stock', (await stockRows()) === before, { before, after: await stockRows() })
    await issue((_c, asked) => asked)
    const cleared = sync ? await sync(tx, moId) : -1
    check('the store issues MR-2627-0003 in full: all 4 cleared by themselves', cleared === 4 && (await openPending(tx, moId)).length === 0, cleared)
  })
  await scenario(tx, 'issued', async () => {
    await issue((_c, asked) => asked)
    await receiveB001()
    const r = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }]))
    check('material issued in full: 15 stitched saves, nothing pending', r.code === 'SAVED' && (await tx.materialPending.count({ where: { moId } })) === 0, r)
  })
  await scenario(tx, 'tenwash', async () => {
    await issue((c, asked) => (c === 'RAW-001' ? 10 : asked))
    await receiveB001()
    const r = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }]))
    check('10 wash care issued: 15 stitched refused, "Wash care issued for 10 pcs only."', r.code === 'MATERIAL_SHORT' && /wash care issued for 10 pcs only\./i.test(r.message) && !/BUTTON issued/i.test(r.message), r.message)
  })
  await scenario(tx, 'twolines', async () => {
    await issue((c, asked) => (c === 'RAW-001' ? 15 : asked))
    await receiveB001()
    const why = await tx.lossReason.findFirst({ where: { isActive: true, appliesTo: { not: 'FABRIC' } } as never, select: { id: true } })
    const r = await tried(() => work([{ bundleId: b001.bundleId, done: 10 }, { bundleId: b001.bundleId, damaged: 5, damagedReasonId: why?.id ?? null }], { reason: 'Torn at the seam' }))
    check('B001 on two lines (10 good, 5 damaged), 15 wash care issued: counted once, 15 pcs, saved', r.code === 'SAVED', r)
  })
  await scenario(tx, 'nomr', async () => {
    await issue((_c, asked) => asked)
    const wash = mr3.lines.find((l) => l.item.code === 'RAW-001')!
    await tx.materialRequisitionLine.delete({ where: { id: wash.id } })
    await receiveB001()
    const r = await tried(() => work([{ bundleId: b001.bundleId, done: 15 }]))
    check('wash care on no requisition at all: refused, saying it was never asked for', r.code === 'MATERIAL_SHORT' && /WASH CARE: not asked for on any requisition yet\./i.test(r.message), r.message)
  })
  await scenario(tx, 'unitreturn', async () => {
    // The 120 pcs sent to an outside unit with 90 buttons (enough for 10 pcs); the unit returns B001's 15 done.
    const lines = card.lines.map((l) => ({ bundleId: l.bundleId, qty: l.dispatchedQty }))
    const moLineId = (await tx.productionBundle.findUniqueOrThrow({ where: { id: lines[0].bundleId } })).moLineId
    const button = mr3.lines.find((l) => l.item.code === 'BUT-001/18L-WT')!
    await issue((c, asked) => (c === 'BUT-001/18L-WT' ? 90 : asked))
    await floor.cancelTransfer(tx, card.id, 'Going to an outside unit instead (check)', user.id)
    const unit = await tx.supplier.findFirstOrThrow({ where: { isActive: true } as never, select: { id: true } })
    await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
    await tx.mOStep.update({ where: { id: stitching.id }, data: { ratePerPiece: 12 } })
    await tx.floorChallanValue.create({ data: { moLineId, fromStepId: fusing.id, valuePerPiece: 410, askedById: user.id, approvedById: user.id, approvedAt: new Date(), note: 'check' } as never })
    const { transfer } = await floor.dispatch(tx, moId, floor.dispatchSchema.parse({ fromStepId: fusing.id, toStepId: stitching.id, vendorId: unit.id, lines, trims: [{ mrLineId: button.id, qty: 90, suggested: 1080 }] }), user.id)
    const t = await tx.processTransfer.findUniqueOrThrow({ where: { id: transfer.id }, select: { jobWorkOrderId: true } })
    const bells = await tx.notification.count({ where: { type: 'MATERIAL_PENDING' } })
    const r = await tried(() => floor.vendorReturn(tx, t.jobWorkOrderId!, floor.vendorReturnSchema.parse({ lines: [{ bundleId: lines[0].bundleId, accepted: 15 }] }), user.id, { mayApprove: true }))
    const rows = await tx.materialPending.findMany({ where: { moId }, select: { allowedById: true, vendorId: true, pieces: true, itemId: true } })
    check('the unit returns 15 done with buttons for 10: the return is saved, never refused', r.code === 'SAVED', r)
    // Only what the unit was given counts (the owner): its card carried buttons alone, so all four items are short for it.
    check(
      '… Material pending kept by itself for all four items (the unit was given only 90 buttons), against the unit, allowed by nobody',
      rows.length === 4 && rows.some((x) => x.itemId === button.itemId) && rows.every((x) => x.allowedById === null && x.vendorId === unit.id && x.pieces === 15),
      rows,
    )
    check('… and the production managers told', (await tx.notification.count({ where: { type: 'MATERIAL_PENDING' } })) > bells)
  })
}

/** Closing (Task 5): refused while Material pending is open. */
async function closeChecks(tx: Tx, moId: string) {
  const floor = await import('../apps/api/src/services/floor.service')
  const prod = await import('../apps/api/src/routes/production.routes')
  const user = await tx.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const stitching = await tx.mOStep.findFirstOrThrow({ where: { moId, name: 'Stitching' }, select: { id: true } })
  const card = await tx.processTransfer.findFirstOrThrow({ where: { transferNumber: 'FUS/2627-MO0001/01' }, include: { lines: true } })
  const mr3 = await tx.materialRequisition.findFirstOrThrow({ where: { mrNumber: 'MR-2627-0003' }, include: { lines: { include: { item: true } } } })
  const codeOf = async (run: () => Promise<unknown>) => {
    await tx.$executeRawUnsafe('SAVEPOINT sp_close')
    try {
      await run()
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_close')
      return { code: 'DONE', message: '' }
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_close')
      return { code: (e as { code?: string }).code ?? 'ERR', message: (e as Error).message }
    }
  }
  await scenario(tx, 'closing', async () => {
    // Everything issued but the wash care; 15 pcs allowed without it.
    for (const l of mr3.lines) await tx.materialRequisitionLine.update({ where: { id: l.id }, data: { issuedQty: l.item.code === 'RAW-001' ? 0 : l.requestedQty } })
    const b = card.lines[0]
    await floor.receive(tx, card.id, floor.receiveSchema.parse({ lines: [{ lineId: b.id, qty: b.dispatchedQty }] }), user.id, { mayApprove: true })
    await floor.recordWork(tx, moId, stitching.id, floor.workSchema.parse({ lines: [{ bundleId: b.bundleId, done: 15 }], materialReason: 'Store closed today' }), user.id, { mayApprove: true })
    const close = await codeOf(() => prod.closeMo(tx, moId, user.id, 'Called off (check)'))
    check('Close with wash care pending: refused MATERIAL_PENDING', close.code === 'MATERIAL_PENDING', close)
    check('… "cannot be closed: material is pending at Stitching — WASH CARE, 15 … short (allowed by …: "Store closed today"). Issue it on MR-2627-0003 first."', /cannot be closed: material is pending at Stitching — WASH CARE, 15 \S* ?short \(allowed by .+ on \d+ \w+: "Store closed today"\)\. Issue it on MR-2627-0003 first\./i.test(close.message), close.message)
    const short = await codeOf(() => prod.completeShortMo(tx, moId, user.id, 'Finishing short (check)'))
    check('Complete short: refused the same', short.code === 'MATERIAL_PENDING' && /cannot be completed short/.test(short.message), short)
    const wash = mr3.lines.find((l) => l.item.code === 'RAW-001')!
    await tx.materialRequisitionLine.update({ where: { id: wash.id }, data: { issuedQty: wash.requestedQty } })
    const after = await codeOf(() => prod.closeMo(tx, moId, user.id, 'Called off (check)'))
    check('the wash care issued: Close is no longer stopped by material', after.code !== 'MATERIAL_PENDING', after)
  })
}

/** The "Work ahead of material" report (Task 6). */
async function reportChecks(tx: Tx, moId: string) {
  const floor = await import('../apps/api/src/services/floor.service')
  const { workAheadOfMaterial } = await import('../apps/api/src/reports/definitions/work-ahead-of-material')
  const user = await tx.user.findFirstOrThrow({ where: { email: 'test.admin@ldcm.test' }, select: { id: true } })
  const stitching = await tx.mOStep.findFirstOrThrow({ where: { moId, name: 'Stitching' }, select: { id: true } })
  const card = await tx.processTransfer.findFirstOrThrow({ where: { transferNumber: 'FUS/2627-MO0001/01' }, include: { lines: true } })
  const run = async () => (await workAheadOfMaterial.run({ tx, params: { q: 'LDCM-2627-MO0001' }, rowCap: 1000 } as never)).rows
  check('nothing worked ahead of its material on MO0001: the report lists nothing for it', (await run()).length === 0, await run())
  await scenario(tx, 'report', async () => {
    const b = card.lines[0]
    await floor.receive(tx, card.id, floor.receiveSchema.parse({ lines: [{ lineId: b.id, qty: b.dispatchedQty }] }), user.id, { mayApprove: true })
    await floor.recordWork(tx, moId, stitching.id, floor.workSchema.parse({ lines: [{ bundleId: b.bundleId, done: 15 }], materialReason: 'Store closed today' }), user.id, { mayApprove: true })
    const rows = await run()
    const wash = rows.find((r) => /wash care/i.test(String(r.item)))
    check('15 pcs allowed with nothing issued: four rows for Stitching', rows.length === 4 && rows.every((r) => r.stage === 'Stitching' && r.where === 'Our floor'), rows)
    check('… Wash care: worked 15, the issue covers 0, 15 short, on MR-2627-0003', wash?.worked === 15 && wash.covers === 0 && wash.short === 15 && wash.requisition === 'MR-2627-0003', wash)
  })
}

async function database() {
  const { prisma } = await import('../packages/database/src/index')
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_restore_production') {
    console.error(`Refusing to run: ${db} is not the production test copy.`)
    process.exitCode = 2
    return
  }
  const { priceBomLines, toLineCreate } = await import('../apps/api/src/services/bom.service')
  const mo = await prisma.manufacturingOrder.findFirstOrThrow({ where: { moNumber: 'LDCM-2627-MO0001' }, select: { id: true, lines: { select: { bomId: true } } } })
  const bomId = mo.lines[0].bomId!
  const ROLLBACK = new Error('ROLLBACK')
  try {
    await prisma.$transaction(
      async (tx) => {
        // ── The BOM item's stage and "must be issued", saved as the BOM window saves a line.
        const wash = await tx.bOMLine.findFirstOrThrow({ where: { bomId, componentItem: { code: 'RAW-001' } }, select: { componentItemId: true, departmentId: true } })
        const fqc = await tx.operation.findFirstOrThrow({ where: { code: 'OP-FINQC' }, select: { id: true } })
        const { priced } = await priceBomLines(tx, [{ componentItemId: wash.componentItemId, departmentId: wash.departmentId, qtyPerUnit: 1, stageOperationId: fqc.id, mustIssue: false }])
        const made = await tx.bOMLine.create({ data: { ...toLineCreate(priced[0]), bomId }, select: { id: true, stageOperationId: true, mustIssue: true } })
        check('a BOM line saved with a stage and "must be issued" off keeps both', made.stageOperationId === fqc.id && made.mustIssue === false, made)
        const { priced: plain } = await priceBomLines(tx, [{ componentItemId: wash.componentItemId, departmentId: wash.departmentId, qtyPerUnit: 1 }])
        const def = await tx.bOMLine.create({ data: { ...toLineCreate(plain[0]), bomId }, select: { id: true, stageOperationId: true, mustIssue: true } })
        check('… a line saved without them: no stage chosen, must be issued (the default)', def.stageOperationId === null && def.mustIssue === true, def)
        const old = await tx.bOMLine.count({ where: { bomId, mustIssue: false } })
        check('… lines saved before this: all "must be issued"', old === 1, old)
        // The two test lines out again (inside the rollback anyway), so the figures below are MO0001's own.
        await tx.bOMLine.deleteMany({ where: { id: { in: [made.id, def.id] } } })

        await readyChecks(tx, mo.id, bomId)
        await workChecks(tx, mo.id)
        await closeChecks(tx, mo.id)
        await reportChecks(tx, mo.id)
        throw ROLLBACK
      },
      { timeout: 300_000, maxWait: 30_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  console.log('(rolled back: nothing kept)')
  await prisma.$disconnect()
}

async function main() {
  await pure()
  if (!process.argv.includes('--pure')) await database()
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
