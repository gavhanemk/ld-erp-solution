/**
 * Step B checks: the same sticker comes back (docs/15 §24, B10–B12).
 *
 * Demo database only. Each case sends rolls of a ZZTEST fabric to ZZTEST JW
 * Unit A (or B) by their stickers, receives them back by sticker, and checks:
 *   - the stickers end where the case says;
 *   - the balance rule holds (still with job worker = open stickers + short held);
 *   - the stock written is the same as the same receipt by quantity alone (the
 *     twin: createJobWorkReturn by quantity in a transaction that is rolled back);
 *   - cancelling the receipt puts every sticker back, and the rule still holds.
 *
 *   E2E_EMAIL=… E2E_PASSWORD=… DATABASE_URL=…lderp_demo… npx tsx tools/check-job-work-rolls-back.ts
 *
 * Runs on its own, and from check-job-work-out.ts (phase B).
 */
import { prisma } from '../packages/database/src/index'
import { createPackages } from '../apps/api/src/services/package.service'
import { createJobWorkReturn } from '../apps/api/src/routes/inventory.routes'
import { BACK_REF, BY_COUNT_EVENT, gapOf, lineLabel, RECEIPT_REFS, SHORT_CLEARED_REF, stickerLines, UNUSED_REF } from '../apps/api/src/services/jobWork/rollsBack.service'

/**
 * B8 (docs/15 §24): on every by-sticker receipt line, its figures are what its
 * stickers say — received + unused = what came back on its rolls (and pieces
 * cut from them) + the new stickers made by count; the by-count figure = the
 * by-count links; loss + damaged + lost = the losses on its stickers + shorts
 * written off. Same-item lines; a converting line has only the by-count test.
 */
export async function b8Faults(receiptIds?: string[]): Promise<string[] & { checked?: number }> {
  const lines = await prisma.jobWorkReturnLine.findMany({
    where: { ...(receiptIds ? { returnId: { in: receiptIds } } : {}), jobWorkReturn: { cancelledAt: null }, challanLine: { rolls: { some: {} } } },
    select: { id: true, returnId: true, itemId: true, receivedQty: true, unworkedQty: true, byCountQty: true, wastedQty: true, damagedQty: true, lostQty: true, jobWorkReturn: { select: { returnNumber: true } }, challanLine: { select: { id: true, itemId: true, rolls: { select: { packageId: true } } } } },
  })
  if (!lines.length) return Object.assign([], { checked: 0 })
  let checked = 0
  const labels = await prisma.$transaction((tx) => stickerLines(tx, [...new Set(lines.map((l) => l.challanLine.id))]))
  const faults: string[] = []
  const r3 = (n: number) => Math.round(n * 1000) / 1000
  for (const l of lines) {
    const sl = labels.get(l.challanLine.id)
    if (!sl) continue
    // The line's stickers, and every piece cut from them since.
    const family = new Set(l.challanLine.rolls.map((r) => r.packageId!).filter(Boolean))
    for (let parents = [...family]; parents.length; ) {
      const kids = await prisma.stockPackage.findMany({ where: { parentId: { in: parents } }, select: { id: true } })
      parents = kids.map((k) => k.id).filter((id) => !family.has(id))
      parents.forEach((id) => family.add(id))
    }
    const ids = [...family]
    // Received by quantity alone (before B, or a line sent without picking): the stock took its stickers oldest first. Not by sticker.
    if (await prisma.stockPackageMove.count({ where: { packageId: { in: ids }, referenceId: l.returnId, type: 'ISSUED' } })) continue
    checked++
    const [returned, losses, shortsOff, links] = await Promise.all([
      prisma.stockPackageMove.findMany({ where: { packageId: { in: ids }, referenceId: l.returnId, type: 'RETURNED', referenceType: { in: [BACK_REF, UNUSED_REF] } }, select: { balanceAfter: true } }),
      prisma.stockPackageMove.findMany({ where: { packageId: { in: ids }, referenceId: l.returnId, type: 'LOSS', referenceType: { in: RECEIPT_REFS } }, select: { qty: true } }),
      prisma.packageHandover.findMany({ where: { packageId: { in: ids }, referenceId: l.returnId, referenceType: SHORT_CLEARED_REF, status: 'COUNTED', receivedQty: 0 }, select: { settledQty: true } }),
      prisma.traceLink.findMany({ where: { eventType: BY_COUNT_EVENT, parentCode: lineLabel(sl), eventId: { startsWith: `${l.returnId}:` }, reversedAt: null }, select: { qty: true } }),
    ])
    const back = r3(returned.reduce((t, m) => t + Number(m.balanceAfter), 0))
    const byLinks = r3(links.reduce((t, x) => t + Number(x.qty), 0))
    const lost = r3(losses.reduce((t, m) => t + Math.abs(Number(m.qty)), 0) + shortsOff.reduce((t, h) => t + Number(h.settledQty), 0))
    const name = `${l.jobWorkReturn.returnNumber} on ${lineLabel(sl)}`
    if (Math.abs(Number(l.byCountQty) - byLinks) > 0.0005) faults.push(`${name}: by count ${Number(l.byCountQty)}, its by-count stickers ${byLinks}`)
    if (l.itemId !== l.challanLine.itemId) continue
    const said = r3(Number(l.receivedQty) + Number(l.unworkedQty))
    if (Math.abs(said - r3(back + byLinks)) > 0.0005) faults.push(`${name}: received + unused ${said}, on its stickers ${back} + by count ${byLinks}`)
    const saidLost = r3(Number(l.wastedQty) + Number(l.damagedQty) + Number(l.lostQty))
    if (Math.abs(saidLost - lost) > 0.0005) faults.push(`${name}: loss + damaged + lost ${saidLost}, on its stickers ${lost}`)
  }
  return Object.assign(faults, { checked })
}

const API = (process.env.E2E_API || 'http://localhost:5114/api').replace(/\/+$/, '')
const APPROVER_EMAIL = 'zztest.jw.approver@ldcottonmills.com'
const APPROVER_PASSWORD = 'ZzTest@2026Jw'
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 700)}` : ''}`)
}
type Res = { status: number; body: any }
type Call = (method: string, path: string, body?: unknown) => Promise<Res>
const okay = (r: Res) => r.status >= 200 && r.status < 300
const round3 = (n: number) => Math.round(n * 1000) / 1000
const rid = () => `zz-b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

async function login(email: string, password: string): Promise<{ token: string; userId: string } | null> {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const j: any = await r.json().catch(() => null)
  const token = j?.accessToken ?? j?.data?.accessToken ?? null
  return token ? { token, userId: j?.data?.user?.id ?? j?.user?.id } : null
}
const caller =
  (token: string): Call =>
  async (method, path, body) => {
    const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
    let j: any = null
    try {
      j = await r.json()
    } catch {}
    return { status: r.status, body: j }
  }

const JW = '/inventory/job-work'
const RCV = '/inventory/job-work/receipts'

export async function phaseB(ctx?: { call: Call; approverCall: Call; userId: string }) {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`select current_database() db`
  if (db !== 'lderp_demo') throw new Error('Refusing to run: not lderp_demo.')
  let call: Call
  let approverCall: Call
  let userId: string
  if (ctx) ({ call, approverCall, userId } = ctx)
  else {
    const me = await login(process.env.E2E_EMAIL!, process.env.E2E_PASSWORD!)
    const ap = await login(APPROVER_EMAIL, APPROVER_PASSWORD)
    if (!me || !ap) throw new Error('Log in failed: run check-job-work-out.ts once first (it makes the approver).')
    call = caller(me.token)
    approverCall = caller(ap.token)
    userId = me.userId ?? (await prisma.user.findFirstOrThrow({ where: { email: process.env.E2E_EMAIL! }, select: { id: true } })).id
  }
  console.log('\nStep B — the same sticker comes back (docs/15 §24)')

  // ── Setup: units, processes, store, a ZZTEST roll fabric ──
  const A = await prisma.supplier.findFirst({ where: { name: 'ZZTEST JW Unit A' }, select: { id: true, name: true } })
  const B = await prisma.supplier.findFirst({ where: { name: 'ZZTEST JW Unit B' }, select: { id: true, name: true } })
  const emb = await prisma.operation.findUnique({ where: { code: 'ZZJWEMB' }, select: { id: true } })
  const wash = await prisma.operation.findUnique({ where: { code: 'ZZJWWSH' }, select: { id: true } })
  const store = await prisma.warehouse.findFirst({ where: { name: 'Fabric Warehouse', isActive: true }, select: { id: true } })
  if (!A || !B || !emb || !wash || !store) throw new Error('Run check-job-work-out.ts once first: it makes ZZTEST JW Unit A and B and the ZZTEST processes.')
  const like = await prisma.item.findFirst({ where: { name: { startsWith: 'ZZTEST Pack Fabric' }, isActive: true }, select: { categoryId: true, uomId: true } })
  if (!like) throw new Error('No ZZTEST Pack Fabric item on the demo to copy a category from.')
  const fabric =
    (await prisma.item.findFirst({ where: { name: 'ZZTEST Roll Fabric B' }, select: { id: true } }))?.id ??
    ((await call('POST', '/masters/items', { name: 'ZZTEST Roll Fabric B', categoryId: like.categoryId, uomId: like.uomId })).body?.data?.id as string)
  const reasons = (await call('GET', `${RCV}/loss-reasons?kind=FABRIC`)).body?.data ?? []
  const lossReason = reasons.find((r: any) => r.paidBy === 'US') ?? reasons[0]
  if (!fabric || !lossReason) throw new Error('No ZZTEST Roll Fabric B, or no loss reason for fabric.')

  /** New rolls of the fabric in the store, at ₹100 a metre, each with a sticker of its own. */
  let lotSeq = 0
  const makeRolls = async (qtys: number[], lot?: string, item: string = fabric) => {
    const total = round3(qtys.reduce((t, q) => t + q, 0))
    const have = (await prisma.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty from ld_erp.stock_ledger where "itemId" = ${item} and "warehouseId" = ${store.id} and ownership = 'OWNED' and "sizeId" is null and "brandId" is null and grade = 'A'`)[0].qty
    const adj = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: 'ZZTEST rolls for the step B checks', lines: [{ itemId: item, countedQty: round3(have + total), unitRate: 100 }] })
    if (adj.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${adj.body.data.id}/approve`, {})
    const made = await prisma.$transaction((tx) =>
      createPackages(tx, {
        spot: { itemId: item, warehouseId: store.id, ownership: 'OWNED', ownerCustomerId: null, brandId: null },
        packType: 'ROLL',
        qtys,
        lotNo: lot ?? `ZZ-B-${Date.now().toString(36)}-${++lotSeq}`,
        sourceType: 'STOCK',
        userId,
        unit: 'mtr',
        itemName: 'ZZTEST Roll Fabric B',
      }),
    )
    return made.map((p) => ({ id: p.id, code: p.code, qty: Number(p.qty) }))
  }
  /** Send rolls out to a job worker on a new order (Send out). */
  const send = async (rolls: Array<{ id: string; qty: number }>, opts: { worker?: { id: string }; op?: string; item?: string } = {}) => {
    const r = await call('POST', JW, {
      fromWarehouseId: store.id,
      jobWorkerId: (opts.worker ?? A).id,
      operationId: opts.op ?? emb.id,
      // Each case takes its own fresh rolls, ahead of older ones left by earlier runs: the store manager's reason.
      fifoReason: 'Matching lot or shade',
      lines: [{ itemId: opts.item ?? fabric, qty: round3(rolls.reduce((t, x) => t + x.qty, 0)), rolls: rolls.map((x) => ({ packageId: x.id, qty: x.qty })) }],
    })
    if (!okay(r)) throw new Error(`Send out failed: ${r.status} ${r.body?.message}`)
    const c = r.body.data
    if (c.status === 'PENDING_APPROVAL') {
      const ap = await approverCall('POST', `${JW}/${c.id}/approve`, {})
      if (!okay(ap)) throw new Error(`Approve failed: ${ap.status} ${ap.body?.message}`)
    }
    return { id: c.id as string, number: c.challanNumber as string, lineId: c.lines[0].id as string, orderLineId: c.lines[0].orderLineId as string }
  }
  const receive = (orderLineId: string, stickers: Record<string, unknown>, extra: Record<string, unknown> = {}, worker = A) =>
    call('POST', RCV, { jobWorkerId: worker.id, theirChallanNo: `ZZB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: [{ orderLineId, receivedQty: 0, warehouseId: store.id, stickers: { rolls: [], shorts: [], ...stickers }, ...extra }] })
  const cancelReceipt = (id: string) => call('PATCH', `${JW}/returns/${id}/cancel`, { reason: 'ZZTEST step B: undo after the check' })
  const cancelChallan = (id: string) => call('PATCH', `${JW}/${id}/cancel`, { reason: 'ZZTEST step B: tidy after the check' })
  const pkg = (id: string) => prisma.stockPackage.findUniqueOrThrow({ where: { id }, select: { id: true, code: true, status: true, warehouseId: true, qty: true, grade: true, parentId: true } }).then((p) => ({ ...p, qty: Number(p.qty) }))
  const unitStore = async (challanId: string) => (await prisma.jobWorkChallan.findUniqueOrThrow({ where: { id: challanId }, select: { toWarehouseId: true } })).toWarehouseId
  /** The balance rule on these lines: every gap nought. */
  const balanced = async (lineIds: string[]) => {
    const lines = await prisma.$transaction((tx) => stickerLines(tx, lineIds))
    return [...lines.values()].every((l) => !l.withStickers || Math.abs(gapOf(l)) < 0.0015)
  }
  const gaps = async (lineIds: string[]) => [...(await prisma.$transaction((tx) => stickerLines(tx, lineIds))).values()].map((l) => ({ line: l.challanNumber, pending: l.pending, open: l.open.map((s) => `${s.code}:${s.qty}`), short: l.shortHeld, gap: gapOf(l) }))
  /** A receipt's stock rows, summed by item, store, grade and way. */
  const ledgerOf = async (returnId: string) => {
    const rows = await prisma.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: returnId }, select: { itemId: true, warehouseId: true, grade: true, inQty: true, outQty: true, unitRate: true } })
    const m = new Map<string, { qty: number; value: number }>()
    for (const r of rows) {
      const dir = Number(r.inQty) > 0 ? 'IN' : 'OUT'
      const q = Number(r.inQty) > 0 ? Number(r.inQty) : Number(r.outQty)
      const k = `${r.itemId}|${r.warehouseId}|${r.grade}|${dir}`
      const v = m.get(k) ?? { qty: 0, value: 0 }
      v.qty = round3(v.qty + q)
      v.value = Math.round((v.value + q * Number(r.unitRate ?? 0)) * 100) / 100
      m.set(k, v)
    }
    return m
  }
  /**
   * The twin: the same receipt by quantity alone, in a transaction rolled back. Run after the real
   * one is cancelled (so what is out is as it was): the stock it writes must match the real one's.
   */
  const twinMatches = async (receiptId: string, real: Map<string, { qty: number; value: number }>) => {
    const r = await prisma.jobWorkReturn.findUniqueOrThrow({ where: { id: receiptId }, select: { challanId: true, lines: true } })
    let twin = new Map<string, { qty: number; value: number }>()
    try {
      await prisma.$transaction(
        async (tx) => {
          const made = await createJobWorkReturn(
            tx,
            {
              challanId: r.challanId,
              lines: r.lines.map((l) => ({
                challanLineId: l.challanLineId,
                orderLineId: l.orderLineId,
                consumedQty: Number(l.consumedQty),
                itemId: l.itemId,
                receivedQty: Number(l.receivedQty),
                wastedQty: Number(l.wastedQty),
                excessLossQty: Number(l.excessLossQty),
                damagedQty: Number(l.damagedQty),
                damagedReasonId: l.damagedReasonId,
                damagedPaidBy: l.damagedPaidBy,
                lostQty: Number(l.lostQty),
                lostReasonId: l.lostReasonId,
                lostPaidBy: l.lostPaidBy,
                rejectedQty: Number(l.rejectedQty),
                unworkedQty: Number(l.unworkedQty),
                warehouseId: l.warehouseId,
              })),
            },
            userId,
          )
          const rows = await tx.stockLedger.findMany({ where: { referenceType: 'JOB_WORK_RETURN', referenceId: made.returnId }, select: { itemId: true, warehouseId: true, grade: true, inQty: true, outQty: true, unitRate: true } })
          for (const x of rows) {
            const dir = Number(x.inQty) > 0 ? 'IN' : 'OUT'
            const q = Number(x.inQty) > 0 ? Number(x.inQty) : Number(x.outQty)
            const k = `${x.itemId}|${x.warehouseId}|${x.grade}|${dir}`
            const v = twin.get(k) ?? { qty: 0, value: 0 }
            v.qty = round3(v.qty + q)
            v.value = Math.round((v.value + q * Number(x.unitRate ?? 0)) * 100) / 100
            twin.set(k, v)
          }
          throw new Error('ROLLBACK')
        },
        { timeout: 60_000 },
      )
    } catch (e) {
      if ((e as Error).message !== 'ROLLBACK') throw e
    }
    const keys = new Set([...real.keys(), ...twin.keys()])
    const diff = [...keys].filter((k) => Math.abs((real.get(k)?.qty ?? 0) - (twin.get(k)?.qty ?? 0)) > 0.0005 || Math.abs((real.get(k)?.value ?? 0) - (twin.get(k)?.value ?? 0)) > 0.05)
    twin = new Map()
    return { ok: diff.length === 0, diff }
  }
  /** Cancel a receipt, then compare its stock with the twin's, and the balance after. */
  /** The "Received by count" tab for job worker A, today: what came back on stickered lines, and how much of it by count. */
  const byCountTab = async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const r = await call('GET', `/reports/job-work-reconciliation/run?section=by-count&jobWorkerId=${A.id}&from=${today}&to=${today}`)
    const rows: any[] = r.body?.data?.rows ?? []
    return { ok: okay(r), back: round3(rows.reduce((t, x) => t + Number(x.back ?? 0), 0)), byCount: round3(rows.reduce((t, x) => t + Number(x.byCount ?? 0), 0)) }
  }
  /** A sticker's story as Track & Trace shows it: each step's title, and whether it was undone since. */
  const story = async (id: string): Promise<Array<{ t: string; undone: boolean }>> => ((await call('GET', `/trace/package/${id}`)).body?.data?.steps ?? []).map((x: any) => ({ t: String(x.title), undone: !!x.undone }))
  const says = (steps: Array<{ t: string; undone: boolean }>, start: string, undone = false) => steps.some((x) => x.t.startsWith(start) && x.undone === undone)
  const undoAndTwin = async (name: string, receiptId: string, lineIds: string[]) => {
    const b8 = await b8Faults([receiptId])
    check(`${name}: its figures are what its stickers say (B8)`, b8.length === 0, b8)
    const real = await ledgerOf(receiptId)
    const c = await cancelReceipt(receiptId)
    check(`${name}: cancelled, every sticker back as it was`, okay(c), [c.status, c.body?.message])
    check(`${name}: after the cancel the balance rule holds`, await balanced(lineIds), await gaps(lineIds))
    const t = await twinMatches(receiptId, real)
    check(`${name}: stock quantity and value as by quantity alone`, t.ok, t.diff)
  }

  // ── Bystanders: an older roll of the same cloth in the store, one usable and one to inspect, that no case may touch ──
  // (a cancel taking its goods out on another receipt's stickers, oldest first, would take these).
  const bystander = async (grade: 'A' | 'Q') => {
    const lotNo = `ZZ-B-BYSTANDER-${grade}`
    const have = await prisma.stockPackage.findFirst({ where: { itemId: fabric, warehouseId: store.id, lotNo, status: 'IN_STOCK', qty: 50 }, select: { id: true } })
    if (have) return have.id
    if (grade === 'A') return (await makeRolls([50], lotNo))[0].id
    return prisma.$transaction(async (tx) => {
      const { recordMovement } = await import('../apps/api/src/services/stock.service')
      await recordMovement(tx, { itemId: fabric, warehouseId: store.id, transactionType: 'ADJUSTMENT', direction: 'IN', qty: 50, unitRate: 100, grade: 'Q', referenceType: 'ZZTEST_STEP_B', referenceId: 'zz-step-b-bystander', notes: 'ZZTEST step B: a roll to inspect that no check may touch' })
      const [p] = await createPackages(tx, { spot: { itemId: fabric, warehouseId: store.id, ownership: 'OWNED', ownerCustomerId: null, brandId: null }, packType: 'ROLL', qtys: [50], lotNo, sourceType: 'STOCK', userId, unit: 'mtr', itemName: 'ZZTEST Roll Fabric B', grade: 'Q' })
      return p.id
    })
  }
  const bystanders = [await bystander('A'), await bystander('Q')]
  const startedAt = new Date()

  // ── 1. Three rolls out, the newest back first ──
  {
    const [r1, r2, r3] = await makeRolls([100, 100, 100])
    const ch = await send([r1, r2, r3])
    const unit = await unitStore(ch.id)
    // Receive back's list: the line's stickers still there, with what each went out with.
    const listed = ((await call('GET', `${RCV}/pending?jobWorkerId=${A.id}`)).body?.data ?? []).find((x: any) => x.orderLineId === ch.orderLineId)
    const onIt = listed?.challanLines?.find((c: any) => c.id === ch.lineId)?.stickers
    check(
      "1. Receive back's list gives the line's stickers: all three, 100 each, sent and still there, nothing short",
      onIt?.label === `${ch.number}/1` && onIt.open.length === 3 && onIt.open.every((x: any) => x.sent === 100 && x.qty === 100) && [r1, r2, r3].every((r) => onIt.open.some((x: any) => x.id === r.id)) && onIt.shortHeld === 0,
      onIt,
    )
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r3.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const after = await Promise.all([pkg(r1.id), pkg(r2.id), pkg(r3.id)])
    check(
      '1. three rolls out, the newest back first: that sticker back (to inspect), the other two still at the job worker',
      okay(back) && after[2].warehouseId === store.id && after[2].grade === 'Q' && after[2].status === 'IN_STOCK' && after[0].warehouseId === unit && after[1].warehouseId === unit,
      [back.status, back.body?.message, after.map((p) => [p.code, p.status, p.warehouseId === unit ? 'unit' : p.warehouseId === store.id ? 'store' : '?', p.grade])],
    )
    check('1. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(back)) {
      await undoAndTwin('1', back.body.data.receipts[0].id, [ch.lineId])
      const r3b = await pkg(r3.id)
      check('1. …cancelled: the newest is at the job worker again', r3b.warehouseId === unit && r3b.status === 'IN_STOCK' && r3b.qty === 100, r3b)
    }
    await cancelChallan(ch.id)
  }

  // ── 2. A whole roll back short: once as process loss, once as short held ──
  for (const asShort of [false, true]) {
    const [r] = await makeRolls([100])
    const ch = await send([r])
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 97, wholeRoll: true, ...(asShort ? { shortQty: 3 } : { lossQty: 3, lossReasonId: lossReason.id }) }] })
    const p = await pkg(r.id)
    const [l] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    check(
      asShort ? '2b. a whole roll back 3 short, held: the sticker back with 97, 3 still with the job worker as short held' : '2a. a whole roll back 3 short as process loss: the sticker back with 97, nothing still out',
      okay(back) && p.qty === 97 && p.warehouseId === store.id && (asShort ? l.pending === 3 && l.shortHeld === 3 : l.pending === 0 && l.shortHeld === 0),
      [back.status, back.body?.message, p, { pending: l?.pending, short: l?.shortHeld }],
    )
    check(`2${asShort ? 'b' : 'a'}. …the balance rule holds`, await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(back)) await undoAndTwin(`2${asShort ? 'b' : 'a'}`, back.body.data.receipts[0].id, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 3. Half a roll back ──
  {
    const [r] = await makeRolls([100])
    const ch = await send([r])
    const unit = await unitStore(ch.id)
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 50, wholeRoll: false }] })
    const child = await prisma.stockPackage.findFirst({ where: { parentId: r.id, warehouseId: store.id, status: 'IN_STOCK' }, select: { id: true, qty: true } })
    const p = await pkg(r.id)
    const [l] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    check(
      '3. half a roll back: a child of 50 in the store, the original at the job worker with 50, still out 50, nothing short',
      okay(back) && Number(child?.qty) === 50 && p.warehouseId === unit && p.qty === 50 && l.pending === 50 && l.shortHeld === 0,
      [back.status, back.body?.message, child, p, { pending: l?.pending, short: l?.shortHeld }],
    )
    check('3. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(back)) {
      await undoAndTwin('3', back.body.data.receipts[0].id, [ch.lineId])
      const pb = await pkg(r.id)
      const kid = child ? await pkg(child.id) : null
      check('3. …cancelled: the child withdrawn, the original whole at the job worker', pb.qty === 100 && pb.warehouseId === unit && kid?.status === 'VOID', [pb, kid])
    }
    await cancelChallan(ch.id)
  }

  // ── 5. Unused back on a same-item order: same sticker, usable, no charge ──
  {
    const [r] = await makeRolls([80])
    const ch = await send([r], { op: wash.id })
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'UNUSED', backQty: 80, wholeRoll: true }] })
    const p = await pkg(r.id)
    const receiptId = back.body?.data?.receipts?.[0]?.id
    const line = receiptId ? await prisma.jobWorkReturnLine.findFirst({ where: { returnId: receiptId }, select: { unworkedQty: true, receivedQty: true, charges: { select: { id: true } } } }) : null
    check(
      '5. an unused roll back on a same-item order: the same sticker, grade A, counted as returned unused, no charge',
      okay(back) && p.warehouseId === store.id && p.grade === 'A' && Number(line?.unworkedQty) === 80 && Number(line?.receivedQty) === 0 && (line?.charges.length ?? 1) === 0,
      [back.status, back.body?.message, p, line],
    )
    check('5. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (receiptId) await undoAndTwin('5', receiptId, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 8. Closed by count, then scanned after all ──
  {
    const lot = `ZZ-B8-${Date.now().toString(36)}`
    const [r1, r2, r3] = await makeRolls([100, 100, 100], lot)
    const ch = await send([r1, r2, r3])
    const unit = await unitStore(ch.id)
    const tab0 = await byCountTab()
    const byCount = await receive(ch.orderLineId, { byCount: { reason: 'CANT_TELL', rolls: [{ qty: 100 }] } })
    const tab1 = await byCountTab()
    check('8. …the "Received by count" tab: 100 came back, all 100 by count', tab0.ok && tab1.ok && round3(tab1.back - tab0.back) === 100 && round3(tab1.byCount - tab0.byCount) === 100, [tab0, tab1])
    const p1 = await pkg(r1.id)
    const made = byCount.body?.data?.receipts?.[0]?.id ? await prisma.stockPackage.findMany({ where: { sourceType: 'JOB_WORK_RETURN', sourceId: byCount.body.data.receipts[0].id }, select: { id: true, qty: true, lotNo: true } }) : []
    check('8. by count: the oldest roll of the lot closed, one new sticker of 100 in the store', okay(byCount) && p1.status === 'EMPTY' && made.length === 1 && Number(made[0].qty) === 100 && made[0].lotNo === lot, [byCount.status, byCount.body?.message, p1, made])
    if (made[0]) {
      const [tn, to] = await Promise.all([story(made[0].id), story(r1.id)])
      check('8. …the trace says it: the new sticker "Came back by count on" the challan line, the old one "Closed by count on" the receipt', says(tn, `Came back by count on ${ch.number}/1`) && says(to, 'Closed by count on JWR-'), [tn.map((x) => x.t), to.map((x) => x.t)])
    }
    const scanned = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const [a1, a2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
    check('8. …then scanned: it is back, and another open roll closed in its place', okay(scanned) && a1.warehouseId === store.id && a1.status === 'IN_STOCK' && a2.status === 'EMPTY', [scanned.status, scanned.body?.message, a1, a2])
    check('8. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(scanned)) {
      const c = await cancelReceipt(scanned.body.data.receipts[0].id)
      const [b1, b2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
      check('8. …that receipt cancelled: the first closed again, the other open again', okay(c) && b1.status === 'EMPTY' && b2.status === 'IN_STOCK' && b2.warehouseId === unit, [c.status, c.body?.message, b1, b2])
    }
    // With no other roll open: the scan stops, naming the fault.
    const r3only = await receive(ch.orderLineId, { byCount: { reason: 'CANT_TELL', rolls: [{ qty: 200 }] } })
    const noOther = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    check('8. …with no other roll open, scanning a closed one stops with the fault', okay(r3only) && noOther.status === 409 && noOther.body?.code === 'REOPEN_NO_OTHER', [r3only.status, r3only.body?.message, noOther.status, noOther.body?.code])
    if (okay(r3only)) await cancelReceipt(r3only.body.data.receipts[0].id)
    if (okay(byCount)) {
      const c = await cancelReceipt(byCount.body.data.receipts[0].id)
      const all = await Promise.all([pkg(r1.id), pkg(r2.id), pkg(r3.id)])
      check('8. …the first by-count receipt cancelled too, after the later ones: all three rolls open at the job worker again', okay(c) && all.every((p) => p.status === 'IN_STOCK' && p.warehouseId === unit && p.qty === 100), [c.status, c.body?.message, all])
    }
    check('8. …all cancelled: the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    await cancelChallan(ch.id)
  }

  // ── 10. Two lots on one line ──
  {
    const l1 = `ZZ-B10a-${Date.now().toString(36)}`
    const l2 = `ZZ-B10b-${Date.now().toString(36)}`
    const [a] = await makeRolls([100], l1)
    const [b] = await makeRolls([100], l2)
    const ch = await send([a, b])
    const noLot = await receive(ch.orderLineId, { byCount: { reason: 'TORN_OR_MISSING', rolls: [{ qty: 100 }] } })
    check('10. two lots on one line: by count without a lot is refused, asking for the lot', noLot.status === 400 && noLot.body?.code === 'PICK_LOT', [noLot.status, noLot.body?.code])
    const lotB = await receive(ch.orderLineId, { byCount: { reason: 'TORN_OR_MISSING', lotNo: l2, rolls: [{ qty: 100 }] } })
    const [pa, pb] = await Promise.all([pkg(a.id), pkg(b.id)])
    check('10. …lot picked: only that lot\'s roll is closed', okay(lotB) && pa.status === 'IN_STOCK' && pb.status === 'EMPTY', [lotB.status, lotB.body?.message, pa, pb])
    if (okay(lotB)) await undoAndTwin('10', lotB.body.data.receipts[0].id, [ch.lineId])
    const unknown = await receive(ch.orderLineId, { byCount: { reason: 'TORN_OR_MISSING', lotNo: null, rolls: [{ qty: 100 }] } })
    const [qa, qb] = await Promise.all([pkg(a.id), pkg(b.id)])
    check('10. …"lot not known": the oldest roll of the line is closed, whatever its lot', okay(unknown) && qa.status === 'EMPTY' && qb.status === 'IN_STOCK', [unknown.status, unknown.body?.message, qa, qb])
    if (okay(unknown)) await undoAndTwin('10 (lot not known)', unknown.body.data.receipts[0].id, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 11. A scan from another challan: same job worker taken on its own; another job worker refused ──
  {
    const [x] = await makeRolls([60])
    const [y] = await makeRolls([60])
    const [z] = await makeRolls([60])
    const chX = await send([x])
    const chY = await send([y])
    const chZ = await send([z], { worker: B })
    const back = await receive(chX.orderLineId, { rolls: [{ packageId: y.id, as: 'PROCESSED', backQty: 60, wholeRoll: true }] })
    const receipt = back.body?.data?.receipts?.[0]
    check('11. a roll of another challan of the same job worker: taken on its own challan, and said so', okay(back) && receipt?.challanNumber === chY.number && (back.body?.message ?? '').includes(chY.number), [back.status, back.body?.message, receipt])
    if (okay(back)) await undoAndTwin('11', receipt.id, [chX.lineId, chY.lineId])
    const other = await receive(chX.orderLineId, { rolls: [{ packageId: z.id, as: 'PROCESSED', backQty: 60, wholeRoll: true }] })
    check("11. …another job worker's roll is refused, naming the challan and the job worker", other.status === 409 && other.body?.code === 'OTHER_JOB_WORKER' && (other.body?.message ?? '').includes(chZ.number) && (other.body?.message ?? '').includes(B.name), [other.status, other.body?.code, other.body?.message])
    for (const c of [chX, chY, chZ]) await cancelChallan(c.id)
  }

  // ── 12. Five rolls back as three (re-rolled) ──
  {
    const rolls = await makeRolls([100, 100, 100, 100, 100])
    const ch = await send(rolls)
    const back = await receive(ch.orderLineId, { byCount: { reason: 'REROLLED_OR_JOINED', rolls: [{ qty: 170 }, { qty: 160 }, { qty: 170 }] } })
    const receiptId = back.body?.data?.receipts?.[0]?.id
    const made = receiptId ? await prisma.stockPackage.findMany({ where: { sourceType: 'JOB_WORK_RETURN', sourceId: receiptId }, orderBy: { code: 'asc' }, select: { qty: true } }) : []
    const states = await Promise.all(rolls.map((r) => pkg(r.id)))
    const line = receiptId ? await prisma.jobWorkReturnLine.findFirst({ where: { returnId: receiptId }, select: { byCountQty: true, byCountReason: true } }) : null
    check(
      '12. five rolls back as three, re-rolled: three new stickers at the metres typed, the five closed, 500 received by count',
      okay(back) && made.map((m) => Number(m.qty)).sort().join() === '160,170,170' && states.every((s) => s.status === 'EMPTY') && Number(line?.byCountQty) === 500 && line?.byCountReason === 'REROLLED_OR_JOINED',
      [back.status, back.body?.message, made, states.map((s) => s.status), line],
    )
    check('12. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (receiptId) await undoAndTwin('12', receiptId, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 13. One roll joined from two challans ──
  {
    const [x] = await makeRolls([100])
    const [y] = await makeRolls([100])
    const chX = await send([x])
    const chY = await send([y])
    const back = await receive(chX.orderLineId, { byCount: { reason: 'REROLLED_OR_JOINED', rolls: [{ qty: 200, parts: [{ challanLineId: chX.lineId, qty: 100 }, { challanLineId: chY.lineId, qty: 100 }] }] } })
    const receipts = back.body?.data?.receipts ?? []
    const made = receipts.length ? await prisma.stockPackage.findMany({ where: { sourceType: 'JOB_WORK_RETURN', sourceId: { in: receipts.map((r: any) => r.id) } }, select: { code: true, qty: true } }) : []
    const links = made.length ? await prisma.traceLink.findMany({ where: { childCode: made[0].code, eventType: 'JOB_WORK_BY_COUNT', reversedAt: null }, select: { parentCode: true, qty: true } }) : []
    const ls = [...(await prisma.$transaction((tx) => stickerLines(tx, [chX.lineId, chY.lineId]))).values()]
    check(
      '13. one roll joined from two challans: one sticker of 200, linked to both lines with 100 each; both settled',
      okay(back) && receipts.length === 2 && made.length === 1 && Number(made[0].qty) === 200 && links.length === 2 && links.every((l) => Number(l.qty) === 100) && ls.every((l) => l.pending === 0),
      [back.status, back.body?.message, receipts.map((r: any) => r.returnNumber), made, links, ls.map((l) => l.pending)],
    )
    check('13. …the balance rule holds', await balanced([chX.lineId, chY.lineId]), await gaps([chX.lineId, chY.lineId]))
    for (const r of [...receipts].reverse()) await cancelReceipt(r.id)
    check('13. …cancelled: the balance rule holds', await balanced([chX.lineId, chY.lineId]), await gaps([chX.lineId, chY.lineId]))
    for (const c of [chX, chY]) await cancelChallan(c.id)
  }

  // ── 19. A short cleared: by a later receipt, and as process loss ──
  for (const how of ['later receipt', 'process loss'] as const) {
    const [r] = await makeRolls([100])
    const ch = await send([r])
    const first = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 96, wholeRoll: true, shortQty: 4 }] })
    const clear =
      how === 'later receipt'
        ? await receive(ch.orderLineId, { byCount: { reason: 'TORN_OR_MISSING', rolls: [{ qty: 4 }] } })
        : await receive(ch.orderLineId, { shorts: [{ challanLineId: ch.lineId, qty: 4, as: 'LOSS', reasonId: lossReason.id }] })
    const [l] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    const p = await pkg(r.id)
    check(`19. a short of 4 cleared by ${how}: nothing still out, nothing short, the roll's sticker untouched (96 in the store)`, okay(first) && okay(clear) && l.pending === 0 && l.shortHeld === 0 && p.qty === 96 && p.warehouseId === store.id, [first.status, clear.status, clear.body?.message, { pending: l.pending, short: l.shortHeld }, p])
    check(`19. …the balance rule holds (${how})`, await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(clear)) await undoAndTwin(`19 (${how})`, clear.body.data.receipts[0].id, [ch.lineId])
    if (okay(first)) await cancelReceipt(first.body.data.receipts[0].id)
    await cancelChallan(ch.id)
  }

  // ── 20. A torn sticker, roll known: picked from the list, reprinted — not by count ──
  {
    const [r] = await makeRolls([70])
    const ch = await send([r])
    const tabBefore = await byCountTab()
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 70, wholeRoll: true, scanned: false }] })
    const receiptId = back.body?.data?.receipts?.[0]?.id
    const line = receiptId ? await prisma.jobWorkReturnLine.findFirst({ where: { returnId: receiptId }, select: { byCountQty: true, byCountReason: true } }) : null
    const h = receiptId ? await prisma.packageHandover.findFirst({ where: { packageId: r.id, referenceId: receiptId }, select: { scanned: true } }) : null
    check('20. a torn sticker picked from the list: picked, not scanned, and not received by count', okay(back) && Number(line?.byCountQty) === 0 && line?.byCountReason == null && h?.scanned === false, [back.status, back.body?.message, line, h])
    check('20. …and the receipt says to reprint its sticker', (back.body?.message ?? '').includes(`${r.code} was picked from the list, not scanned: reprint its sticker`), back.body?.message)
    const tabAfter = await byCountTab()
    check(
      '20. …the "Received by count" tab: the 70 counted as came back, none of it by count',
      tabBefore.ok && tabAfter.ok && round3(tabAfter.back - tabBefore.back) === 70 && tabAfter.byCount === tabBefore.byCount,
      [tabBefore, tabAfter],
    )
    if (receiptId) await undoAndTwin('20', receiptId, [ch.lineId])
    await cancelChallan(ch.id)
  }
  // ══ Round two ══
  const checksOk = [{ check: 'Position', ok: true }, { check: 'Colour', ok: true }]
  const lossReasonPcs = ((await call('GET', `${RCV}/loss-reasons?kind=PIECES`)).body?.data ?? [])[0]
  const receiptOf = (r: Res) => r.body?.data?.receipts?.[0]?.id as string | undefined
  const lineOf = (receiptId: string) => prisma.jobWorkReturnLine.findFirstOrThrow({ where: { returnId: receiptId }, select: { id: true } })
  const closeByHand = (challanId: string) => approverCall('POST', `${JW}/${challanId}/close`, { reason: 'ZZTEST step B: written off as lost', lossReasonId: lossReason.id })
  const closeReceiptOf = async (challanId: string) => (await prisma.jobWorkReturn.findFirst({ where: { challanId, notes: { startsWith: 'Closed by hand' }, cancelledAt: null }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id

  // ── 4. Inspected by sticker: one passed, one rejected, one held for rework and sent back by its sticker ──
  {
    const [r1, r2, r3] = await makeRolls([100, 100, 100])
    const ch = await send([r1, r2, r3])
    const back = await receive(ch.orderLineId, { rolls: [r1, r2, r3].map((r) => ({ packageId: r.id, as: 'PROCESSED', backQty: 100, wholeRoll: true })) })
    const rec = receiptOf(back)!
    const rl = await lineOf(rec)
    const waiting = ((await call('GET', `${RCV}/to-inspect?jobWorkerId=${A.id}`)).body?.data?.lines ?? []).find((x: any) => x.returnLineId === rl.id)
    check(
      "4. the inspection window's list gives the line's three stickers waiting, 100 each",
      (waiting?.stickers ?? []).length === 3 && [r1, r2, r3].every((r) => waiting.stickers.some((x: any) => x.id === r.id && x.qty === 100)),
      waiting?.stickers,
    )
    const q = await call('POST', `${RCV}/inspections`, {
      returnId: rec,
      requestId: rid(),
      lines: [
        {
          returnLineId: rl.id,
          inspectedQty: 300,
          passedQty: 100,
          rejectedQty: 100,
          rejectReasonId: lossReason.id,
          reworkQty: 100,
          checks: checksOk,
          stickers: [
            { packageId: r1.id, outcome: 'PASSED', qty: 100 },
            { packageId: r2.id, outcome: 'REJECTED', qty: 100 },
            { packageId: r3.id, outcome: 'REWORK', qty: 100 },
          ],
        },
      ],
    })
    const [a1, a2, a3] = await Promise.all([pkg(r1.id), pkg(r2.id), pkg(r3.id)])
    check('4. inspected by sticker: one passed (grade A), one rejected (grade R), one held for rework (still to inspect)', okay(q) && a1.grade === 'A' && a2.grade === 'R' && a3.grade === 'Q', [q.status, q.body?.message, [a1, a2, a3].map((p) => [p.code, p.grade])])
    const held = ((await call('GET', `${RCV}/to-inspect?jobWorkerId=${A.id}`)).body?.data?.rework ?? []).find((x: any) => x.returnLineId === rl.id)
    check('4. …the rework list gives the one sticker held for rework, for Send back to tick', (held?.stickers ?? []).length === 1 && held.stickers[0].id === r3.id, held?.stickers)
    const rw = await call('POST', `${RCV}/${rec}/rework`, { requestId: rid(), lines: [{ returnLineId: rl.id, qty: 100, packageIds: [r3.id] }] })
    const unit = await unitStore(ch.id)
    const rwRolls = okay(rw) ? await prisma.jobWorkChallanRoll.findMany({ where: { line: { challanId: rw.body.data.id } }, select: { packageId: true } }) : []
    const b3 = await pkg(r3.id)
    check('4. …sent back for rework by its sticker: that roll at the job worker, on the rework challan', okay(rw) && b3.warehouseId === unit && rwRolls.some((x) => x.packageId === r3.id), [rw.status, rw.body?.message, b3, rwRolls])
    if (okay(rw)) {
      const rwLineId = (await prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId: rw.body.data.id }, select: { id: true } })).id
      const both = await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId, rwLineId]))
      check(
        '4. …out again on rework, the roll is open on the rework line only, not on the first challan too; the balance rule holds on both',
        !both.get(ch.lineId)!.open.some((x) => x.id === r3.id) && both.get(rwLineId)!.open.some((x) => x.id === r3.id) && (await balanced([ch.lineId, rwLineId])),
        [both.get(ch.lineId)!.open.map((x) => x.code), both.get(rwLineId)!.open.map((x) => x.code), await gaps([ch.lineId, rwLineId])],
      )
    }
    if (okay(rw)) await cancelChallan(rw.body.data.id)
    const c3 = await pkg(r3.id)
    check('4. …that rework challan cancelled: the roll back in the hold, to inspect', c3.warehouseId === store.id && c3.grade === 'Q', c3)
    const backStep = ((await call('GET', `/trace/package/${r2.id}`)).body?.data?.steps ?? []).find((x: any) => String(x.title).startsWith(`Back from ${A.name}`))
    check("4. …the trace's 'Back from' step says what came back on it (100), not the change on the sticker", String(backStep?.detail ?? '').startsWith('100 '), backStep)
    const [t2, t3] = await Promise.all([story(r2.id), story(r3.id)])
    check(
      '4. …the trace says it: sent to the job worker, back on the receipt, inspected (rejected); held for rework, sent again (undone once that challan was cancelled)',
      says(t2, `Sent to ${A.name} on JW-`) && says(t2, `Back from ${A.name} on JWR-`) && says(t2, 'Inspected on JWQ-') && t2.some((x) => /^Inspected on JWQ-.*: rejected/.test(x.t)) && says(t3, 'Held for rework on JWQ-') && says(t3, `Sent again for rework to ${A.name} on JW-`, true),
      [t2.map((x) => x.t), t3.map((x) => `${x.t}${x.undone ? ' (undone)' : ''}`)],
    )
    if (okay(q)) {
      const cq = await call('PATCH', `${RCV}/inspections/${q.body.data.id}/cancel`, { reason: 'ZZTEST step B: undo the inspection' })
      const [d1, d2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
      check('4. …inspection cancelled: exactly those stickers back to inspect', okay(cq) && d1.grade === 'Q' && d2.grade === 'Q' && d1.warehouseId === store.id, [cq.status, cq.body?.message, d1, d2])
    }
    await undoAndTwin('4', rec, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 6. A box of buttons partly used: made into panels, the rest back unused on a child, the box empty ──
  {
    const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
    const box =
      (await prisma.item.findFirst({ where: { name: 'ZZTEST Button Box B' }, select: { id: true } }))?.id ??
      ((await call('POST', '/masters/items', { name: 'ZZTEST Button Box B', categoryId: like.categoryId, uomId: pcs.id })).body?.data?.id as string)
    const panel =
      (await prisma.item.findFirst({ where: { name: 'ZZTEST Buttoned Panel B' }, select: { id: true } }))?.id ??
      ((await call('POST', '/masters/items', { name: 'ZZTEST Buttoned Panel B', categoryId: like.categoryId, uomId: pcs.id })).body?.data?.id as string)
    const cut = await prisma.operation.findUnique({ where: { code: 'ZZJWCUT' }, select: { id: true } })
    const haveBox = (await prisma.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty from ld_erp.stock_ledger where "itemId" = ${box} and "warehouseId" = ${store.id} and ownership = 'OWNED' and "sizeId" is null and "brandId" is null and grade = 'A'`)[0].qty
    const adj = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: 'ZZTEST button box for step B', lines: [{ itemId: box, countedQty: round3(haveBox + 144), unitRate: 2 }] })
    if (adj.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${adj.body.data.id}/approve`, {})
    const [b] = await prisma.$transaction((tx) => createPackages(tx, { spot: { itemId: box, warehouseId: store.id, ownership: 'OWNED', ownerCustomerId: null, brandId: null }, packType: 'BOX', qtys: [144], sourceType: 'STOCK', userId, unit: 'pcs', itemName: 'ZZTEST Button Box B' }))
    const ord = cut ? await call('POST', '/inventory/job-work/orders', { jobWorkerId: A.id, operationId: cut.id, release: true, lines: [{ inputItemId: box, plannedQty: 144, outputItemId: panel, yieldPerInput: 1 }] }) : null
    const out = ord && okay(ord) ? await call('POST', JW, { fromWarehouseId: store.id, jobWorkerId: A.id, orderId: ord.body.data.id, fifoReason: 'Matching lot or shade', lines: [{ itemId: box, qty: 144, rolls: [{ packageId: b.id, qty: 144 }] }] }) : null
    if (!out || !okay(out)) {
      check('6. a box of buttons sent on a converting order', false, [ord?.status, ord?.body?.message, out?.status, out?.body?.message])
    } else {
      const c = out.body.data
      const back = await call('POST', RCV, {
        jobWorkerId: A.id,
        theirChallanNo: `ZZB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        requestId: rid(),
        lines: [{ orderLineId: c.lines[0].orderLineId, receivedQty: 0, warehouseId: store.id, stickers: { rolls: [{ packageId: b.id, as: 'MADE_INTO', wholeRoll: true, usedQty: 100, backQty: 44 }], shorts: [], madeInto: [100] } }],
      })
      const rec = receiptOf(back)
      const boxNow = await pkg(b.id)
      const child = await prisma.stockPackage.findFirst({ where: { parentId: b.id, warehouseId: store.id, status: 'IN_STOCK' }, select: { qty: true, grade: true } })
      const made = rec ? await prisma.stockPackage.findMany({ where: { sourceType: 'JOB_WORK_RETURN', sourceId: rec }, select: { code: true, qty: true, itemId: true } }) : []
      const link = made[0] ? await prisma.traceLink.findFirst({ where: { childCode: made[0].code, parentCode: b.code, eventType: 'JOB_WORK_BACK', reversedAt: null } }) : null
      check(
        '6. a box partly used: 100 made into panels (a new sticker, linked to the box), the 44 left back unused on a child, the box empty',
        okay(back) && boxNow.status === 'EMPTY' && Number(child?.qty) === 44 && child?.grade === 'A' && made.length === 1 && Number(made[0].qty) === 100 && made[0].itemId === panel && !!link,
        [back.status, back.body?.message, boxNow, child, made, !!link],
      )
      if (made[0]) {
        const [tm, tb] = await Promise.all([story((await prisma.stockPackage.findFirstOrThrow({ where: { code: made[0].code }, select: { id: true } })).id), story(b.id)])
        check('6. …the trace says it: the panels "Made from" the box, the box "Made into" the panels and "Used at" the job worker', says(tm, `Made from ${b.code}`) && says(tb, `Made into ${made[0].code}`) && says(tb, `Used at ${A.name}`), [tm.map((x) => x.t), tb.map((x) => x.t)])
      }
      check('6. …the balance rule holds', await balanced([c.lines[0].id]), await gaps([c.lines[0].id]))
      if (rec) await undoAndTwin('6', rec, [c.lines[0].id])
      await cancelChallan(c.id)
    }
  }

  // ── 7. A customer's roll beside ours in the hold: inspecting ours never touches theirs ──
  {
    const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true }, select: { id: true } })
    // Theirs first, so it is the older roll waiting for inspection in the store.
    const theirs = await prisma.$transaction(async (tx) => {
      const { recordMovement } = await import('../apps/api/src/services/stock.service')
      await recordMovement(tx, { itemId: fabric, warehouseId: store.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust.id, transactionType: 'ADJUSTMENT', direction: 'IN', qty: 100, unitRate: 0, grade: 'Q', referenceType: 'ZZTEST_STEP_B', referenceId: 'zz-step-b-customer' })
      const [p] = await createPackages(tx, { spot: { itemId: fabric, warehouseId: store.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust.id }, packType: 'ROLL', qtys: [100], sourceType: 'STOCK', userId, unit: 'mtr', itemName: 'ZZTEST Roll Fabric B', grade: 'Q' })
      return p
    })
    const [ours] = await makeRolls([100])
    const ch = await send([ours])
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: ours.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const rec = receiptOf(back)!
    const rl = await lineOf(rec)
    // No stickers named: the outcome takes this receipt line's own, never the older customer's roll.
    const q = await call('POST', `${RCV}/inspections`, { returnId: rec, requestId: rid(), lines: [{ returnLineId: rl.id, inspectedQty: 100, passedQty: 100, checks: checksOk }] })
    const [o, t] = await Promise.all([pkg(ours.id), pkg(theirs.id)])
    check("7. a customer's roll beside ours, waiting too: ours passed (grade A), theirs untouched (still to inspect)", okay(q) && o.grade === 'A' && t.grade === 'Q' && t.status === 'IN_STOCK', [q.status, q.body?.message, o, t])
    if (okay(q)) await call('PATCH', `${RCV}/inspections/${q.body.data.id}/cancel`, { reason: 'ZZTEST step B: undo the inspection' })
    await undoAndTwin('7', rec, [ch.lineId])
    await cancelChallan(ch.id)
    // Theirs taken away again (as a receipt undone, the one way out of the hold): stock and sticker, with any left by an earlier run.
    await prisma.$transaction(async (tx) => {
      const { recordMovement } = await import('../apps/api/src/services/stock.service')
      const left = (await tx.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty from ld_erp.stock_ledger where "referenceType" in ('ZZTEST_STEP_B', 'JOB_WORK_RETURN_CANCELLED') and "referenceId" = 'zz-step-b-customer'`)[0].qty
      if (left > 0) await recordMovement(tx, { itemId: fabric, warehouseId: store.id, ownership: 'CUSTOMER_OWNED', ownerCustomerId: cust.id, transactionType: 'ADJUSTMENT', direction: 'OUT', qty: left, grade: 'Q', referenceType: 'JOB_WORK_RETURN_CANCELLED', referenceId: 'zz-step-b-customer', notes: 'ZZTEST step B: test customer roll taken away', stickers: 'caller', ignoreReservations: true })
      await tx.stockPackage.updateMany({ where: { itemId: fabric, warehouseId: store.id, ownership: 'CUSTOMER_OWNED', grade: 'Q', status: 'IN_STOCK', sourceType: 'STOCK' }, data: { status: 'VOID', qty: 0 } })
    })
    void theirs
  }

  // ── 9. A sticker reprinted for the wrong roll, put right when the real one turns up ──
  {
    const lot = `ZZ-B9-${Date.now().toString(36)}`
    const [r1, r2] = await makeRolls([100, 100], lot)
    const ch = await send([r1, r2])
    const unit = await unitStore(ch.id)
    // Picked from the list as r1 — but the roll was r2.
    const first = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 100, wholeRoll: true, scanned: false }] })
    // Then the real r1 comes back, its own label on it.
    const second = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const [a1, a2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
    check(
      '9. a wrong reprint put right: the real roll back as itself, the other takes its place in the store, and the reprint is asked for',
      okay(first) && okay(second) && a1.warehouseId === store.id && a2.warehouseId === store.id && a2.status === 'IN_STOCK' && (second.body?.message ?? '').includes(`reprint ${r2.code}`),
      [first.status, second.status, second.body?.message, a1, a2],
    )
    check('9. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    if (okay(second)) {
      const c = await cancelReceipt(receiptOf(second)!)
      const [b1, b2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
      check('9. …that receipt cancelled: back as after the first (the picked one in the store, the other at the job worker)', okay(c) && b1.warehouseId === store.id && b1.grade === 'Q' && b2.warehouseId === unit && b2.grade === 'A', [c.status, c.body?.message, b1, b2])
    }
    if (okay(first)) {
      const c = await cancelReceipt(receiptOf(first)!)
      const [b1, b2] = await Promise.all([pkg(r1.id), pkg(r2.id)])
      check('9. …the first cancelled too: both rolls at the job worker as they were sent (grade A), the balance rule holds', okay(c) && b1.warehouseId === unit && b2.warehouseId === unit && b1.grade === 'A' && b2.grade === 'A' && (await balanced([ch.lineId])), [c.status, c.body?.message, b1, b2, await gaps([ch.lineId])])
    }
    await cancelChallan(ch.id)
  }

  // ── 14. Written off as lost: close by hand closes the open stickers as lost, with the reason ──
  {
    const [r1, r2] = await makeRolls([100, 100])
    const ch = await send([r1, r2])
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const closed = await closeByHand(ch.id)
    const p2 = await pkg(r2.id)
    const lossMove = await prisma.stockPackageMove.findFirst({ where: { packageId: r2.id, type: 'LOSS', lossReasonId: lossReason.id }, orderBy: { createdAt: 'desc' } })
    check('14. close by hand: the roll still out closed as lost, with the reason', okay(back) && okay(closed) && p2.status === 'EMPTY' && !!lossMove, [back.status, closed.status, closed.body?.message, p2, !!lossMove])
    check('14. …the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    const cr = await closeReceiptOf(ch.id)
    if (cr) {
      const c = await approverCall('PATCH', `${JW}/returns/${cr}/cancel`, { reason: 'ZZTEST step B: undo the write-off' })
      const q2 = await pkg(r2.id)
      check('14. …the write-off cancelled: that roll open at the job worker again', okay(c) && q2.status === 'IN_STOCK', [c.status, c.body?.message, q2])
    }
    if (okay(back)) await cancelReceipt(receiptOf(back)!)
    check('14. …all cancelled: the balance rule holds', await balanced([ch.lineId]), await gaps([ch.lineId]))
    await cancelChallan(ch.id)
  }

  // ── 15. Every roll scanned and the line settled, but a sticker still open: refused, naming it ──
  {
    const [r1, r2] = await makeRolls([100, 100])
    const ch = await send([r1, r2])
    const unit = await unitStore(ch.id)
    // A sticker on the line that never went out (a mistake on the books): open at the job worker.
    const extra = await prisma.$transaction(async (tx) => {
      const [p] = await createPackages(tx, { spot: { itemId: fabric, warehouseId: unit, ownership: 'OWNED', ownerCustomerId: null }, packType: 'ROLL', qtys: [50], sourceType: 'STOCK', userId, unit: 'mtr', itemName: 'ZZTEST Roll Fabric B', fromPackage: true })
      await tx.jobWorkChallanRoll.create({ data: { lineId: ch.lineId, packageId: p.id, barcode: p.code, qty: 50, grade: 'A', sortOrder: 99 } })
      return p
    })
    const back = await receive(ch.orderLineId, { rolls: [r1, r2].map((r) => ({ packageId: r.id, as: 'PROCESSED', backQty: 100, wholeRoll: true })) })
    check('15. every roll back, the line settled, but a sticker still open: refused, naming it', back.status === 409 && back.body?.code === 'STICKER_STILL_OPEN' && (back.body?.message ?? '').includes(extra.code), [back.status, back.body?.code, back.body?.message])
    check(
      '15. …and the refusal gives the screen the sticker, what it holds and its line, for the three ways out',
      back.body?.data?.challanLineId === ch.lineId && (back.body?.data?.stickers ?? []).some((x: any) => x.id === extra.id && x.code === extra.code && x.qty === 50),
      back.body?.data,
    )
    await prisma.jobWorkChallanRoll.deleteMany({ where: { lineId: ch.lineId, packageId: extra.id } })
    await prisma.stockPackage.update({ where: { id: extra.id }, data: { status: 'VOID', qty: 0 } })
    await cancelChallan(ch.id)
  }

  // ── 16. A roll measuring far from its sticker, said as process loss or as short: no "check it is not another roll" warning ──
  // (Nothing-said-at-all cannot reach a save: a whole roll's measure, short and loss must add up to what it holds, or
  // the server refuses it (ROLL_DIFFERENCE) before any warning is reached. "Nothing declared yet" is the clerk still
  // typing, in the form, before the figures add up — not something this API check can save and read back.)
  {
    const [r2, r3] = await makeRolls([100, 100])
    const ch = await send([r2, r3])
    const back = await receive(ch.orderLineId, {
      rolls: [
        // The 10 difference said as process loss: no warning.
        { packageId: r2.id, as: 'PROCESSED', backQty: 90, wholeRoll: true, lossQty: 10, lossReasonId: lossReason.id },
        // The 10 difference said as short, held against the job worker: no warning either.
        { packageId: r3.id, as: 'PROCESSED', backQty: 90, wholeRoll: true, shortQty: 10 },
      ],
      wrongLabel: [],
    })
    check(
      "16. the difference said as process loss: no \"check it is not another roll\" warning",
      okay(back) && !(back.body?.message ?? '').includes(`${r2.code} measures`),
      [back.status, back.body?.message],
    )
    check(
      "16. …the difference said as short: no warning either",
      okay(back) && !(back.body?.message ?? '').includes(`${r3.code} measures`),
      [back.status, back.body?.message],
    )
    if (okay(back)) await undoAndTwin('16', receiptOf(back)!, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 16b. Scanned by mistake: the sticker flagged to reprint, the real roll put right ──
  {
    const [r1, r2] = await makeRolls([100, 100])
    const ch = await send([r1, r2])
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r1.id, as: 'PROCESSED', backQty: 90, wholeRoll: true, lossQty: 10, lossReasonId: lossReason.id }], wrongLabel: [r2.id] })
    const flagged = await prisma.stockPackageMove.findFirst({ where: { packageId: r2.id, type: 'EDITED', notes: { contains: 'label is on another roll' } } })
    check('16b. the sticker scanned by mistake is flagged to reprint, and stays at the job worker', okay(back) && !!flagged, [back.status, back.body?.message, !!flagged])
    if (okay(back)) await undoAndTwin('16b', receiptOf(back)!, [ch.lineId])
    await cancelChallan(ch.id)
  }

  // ── 17. Rolls from two challans sent on together, then cancelled ──
  {
    const [x] = await makeRolls([100])
    const [y] = await makeRolls([100])
    const chX = await send([x])
    const chY = await send([y])
    const unitA = await unitStore(chX.id)
    const on = await call('POST', JW, { fromWarehouseId: unitA, fromJobWorkerId: A.id, jobWorkerId: B.id, operationId: emb.id, lines: [{ itemId: fabric, qty: 200, rolls: [{ packageId: x.id, qty: 100 }, { packageId: y.id, qty: 100 }] }] })
    if (on.body?.data?.status === 'PENDING_APPROVAL') await approverCall('POST', `${JW}/${on.body.data.id}/approve`, {})
    const src = okay(on) ? await prisma.jobWorkChallanSource.findMany({ where: { line: { challanId: on.body.data.id } }, select: { parentLineId: true, qty: true } }) : []
    const ofX = src.find((s) => s.parentLineId === chX.lineId)
    const ofY = src.find((s) => s.parentLineId === chY.lineId)
    check('17. rolls from two challans sent on together: each challan settled by its own roll (100 and 100, not 200 on the older)', okay(on) && Number(ofX?.qty) === 100 && Number(ofY?.qty) === 100, [on.status, on.body?.message, src])
    check('17. …the balance rule holds on both', await balanced([chX.lineId, chY.lineId]), await gaps([chX.lineId, chY.lineId]))
    if (okay(on)) {
      const c = await cancelChallan(on.body.data.id)
      const [bx, by] = await Promise.all([pkg(x.id), pkg(y.id)])
      check('17. …cancelled: both rolls back at the first job worker, the balance rule holds', okay(c) && bx.warehouseId === unitA && by.warehouseId === unitA && (await balanced([chX.lineId, chY.lineId])), [c.status, c.body?.message, bx, by, await gaps([chX.lineId, chY.lineId])])
    }
    for (const c of [chX, chY]) await cancelChallan(c.id)
  }

  // ── 18. A line on stickers sent on with no rolls picked: refused, or by count with a reason ──
  {
    const [x] = await makeRolls([100])
    const chX = await send([x])
    const unitA = await unitStore(chX.id)
    const body = { fromWarehouseId: unitA, fromJobWorkerId: A.id, jobWorkerId: B.id, operationId: emb.id, lines: [{ itemId: fabric, qty: 100 }] }
    const refused = await call('POST', JW, body)
    check('18. a line on stickers sent on with no rolls picked: refused, asking for the rolls or a reason', refused.status === 400 && refused.body?.code === 'PICK_ROLLS_OR_BY_COUNT', [refused.status, refused.body?.code])
    const byCount = await call('POST', JW, { ...body, lines: [{ ...body.lines[0], byCountReason: 'CANT_TELL' }] })
    if (byCount.body?.data?.status === 'PENDING_APPROVAL') await approverCall('POST', `${JW}/${byCount.body.data.id}/approve`, {})
    // By count it settles the first job worker's oldest open line (another challan's, when one is older): its stickers close for it.
    const src = okay(byCount) ? await prisma.jobWorkChallanSource.findMany({ where: { line: { challanId: byCount.body.data.id } }, select: { parentLineId: true, qty: true } }) : []
    const parents = src.map((x) => x.parentLineId)
    const closedMoves = okay(byCount) ? await prisma.stockPackageMove.findMany({ where: { referenceId: byCount.body.data.id, referenceType: 'JOB_WORK_SENT_ON_BY_COUNT' }, select: { packageId: true, qty: true } }) : []
    const closedQty = round3(closedMoves.reduce((t, m) => t + Math.abs(Number(m.qty)), 0))
    check(
      "18. …by count with a reason: sent on, the first job worker's stickers on the line it settles closed for the 100",
      // A part closed is cut first, so a piece and its roll both carry the move: at least the 100, never on a line it did not settle.
      okay(byCount) && round3(src.reduce((t, x) => t + Number(x.qty), 0)) === 100 && closedQty >= 100 && closedMoves.length > 0,
      [byCount.status, byCount.body?.message, src, closedMoves],
    )
    check('18. …the balance rule holds', await balanced([chX.lineId, ...parents]), await gaps([chX.lineId, ...parents]))
    if (okay(byCount)) {
      const c = await cancelChallan(byCount.body.data.id)
      // The pieces cut to close a part are withdrawn again; the stickers themselves are open again.
      const reopened = (await Promise.all([...new Set(closedMoves.map((m) => m.packageId))].map((id) => pkg(id)))).filter((p) => p.status !== 'VOID')
      check(
        '18. …cancelled: those stickers open at the first job worker again, the balance rule holds',
        okay(c) && reopened.every((p) => p.status === 'IN_STOCK' && p.warehouseId === unitA) && (await balanced([chX.lineId, ...parents])),
        [c.status, c.body?.message, reopened],
      )
    }
    await cancelChallan(chX.id)
  }

  // ── 19c. A short written off as lost ──
  {
    const [r] = await makeRolls([100])
    const ch = await send([r])
    const first = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 96, wholeRoll: true, shortQty: 4 }] })
    const closed = await closeByHand(ch.id)
    const [l] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    const p = await pkg(r.id)
    check('19. a short of 4 written off as lost: nothing out, nothing short, the roll untouched (96 in the store)', okay(first) && okay(closed) && l.pending === 0 && l.shortHeld === 0 && p.qty === 96, [first.status, closed.status, closed.body?.message, { pending: l.pending, short: l.shortHeld }, p])
    check('19. …the balance rule holds (written off)', await balanced([ch.lineId]), await gaps([ch.lineId]))
    const cr = await closeReceiptOf(ch.id)
    if (cr) await approverCall('PATCH', `${JW}/returns/${cr}/cancel`, { reason: 'ZZTEST step B: undo the write-off' })
    if (okay(first)) await cancelReceipt(receiptOf(first)!)
    check('19. …all cancelled: the balance rule holds (written off)', await balanced([ch.lineId]), await gaps([ch.lineId]))
    await cancelChallan(ch.id)
  }
  void lossReasonPcs

  // ── 21. Rework on stickers, its sticker lost at the job worker: back by count, with the reason ──
  {
    const [r] = await makeRolls([100])
    const ch = await send([r])
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const rec = receiptOf(back)!
    const rl = await lineOf(rec)
    const q = await call('POST', `${RCV}/inspections`, { returnId: rec, requestId: rid(), lines: [{ returnLineId: rl.id, inspectedQty: 100, passedQty: 0, reworkQty: 100, checks: checksOk, stickers: [{ packageId: r.id, outcome: 'REWORK', qty: 100 }] }] })
    const rw = okay(q) ? await call('POST', `${RCV}/${rec}/rework`, { requestId: rid(), lines: [{ returnLineId: rl.id, qty: 100, packageIds: [r.id] }] }) : q
    const rwLine = okay(rw) ? (await prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId: rw.body.data.id }, select: { id: true } })).id : null
    check('21. a roll held for rework goes back on its sticker', okay(back) && okay(q) && okay(rw) && !!rwLine, [back.status, q.status, q.body?.message, rw.status, rw.body?.message])
    if (rwLine) check('21. …the balance rule holds on the first challan and the rework challan alike', await balanced([ch.lineId, rwLine]), await gaps([ch.lineId, rwLine]))
    if (rwLine) {
      const byQty = await call('POST', RCV, { jobWorkerId: A.id, theirChallanNo: `ZZB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: [{ orderLineId: ch.orderLineId, challanLineId: rwLine, receivedQty: 100, warehouseId: store.id }] })
      check('21. …its sticker lost there: by quantity alone it is refused, asking for the rolls or by count', byQty.status === 400 && byQty.body?.code === 'STICKERS_EXPECTED', [byQty.status, byQty.body?.code])
      const bc = await receive(ch.orderLineId, { byCount: { reason: 'TORN_OR_MISSING', challanLineId: rwLine, rolls: [{ qty: 100 }] } })
      const bcRec = receiptOf(bc)
      const made = bcRec ? await prisma.stockPackage.findMany({ where: { sourceType: 'JOB_WORK_RETURN', sourceId: bcRec }, select: { qty: true, grade: true, warehouseId: true } }) : []
      const line = bcRec ? await prisma.jobWorkReturnLine.findFirst({ where: { returnId: bcRec }, select: { byCountQty: true, byCountReason: true, challanLineId: true } }) : null
      const p = await pkg(r.id)
      check(
        '21. …by count with a reason it comes back on the rework challan: the old sticker closed there, one new sticker of 100 in the hold to inspect',
        okay(bc) && line?.challanLineId === rwLine && Number(line?.byCountQty) === 100 && line?.byCountReason === 'TORN_OR_MISSING' && p.status === 'EMPTY' && made.length === 1 && Number(made[0].qty) === 100 && made[0].grade === 'Q' && made[0].warehouseId === store.id,
        [bc.status, bc.body?.message, line, p, made],
      )
      check('21. …the balance rule holds on the rework line and the first', await balanced([rwLine, ch.lineId]), await gaps([rwLine, ch.lineId]))
      if (bcRec) await undoAndTwin('21', bcRec, [rwLine])
      const rc = await cancelChallan(rw.body.data.id)
      check('21. …the rework challan cancelled after: the roll back in the hold, held for rework', okay(rc) && (await pkg(r.id)).warehouseId === store.id, [rc.status, rc.body?.message])
    }
    if (okay(q)) await call('PATCH', `${RCV}/inspections/${q.body.data.id}/cancel`, { reason: 'ZZTEST step B: undo the inspection' })
    if (okay(back)) await cancelReceipt(rec)
    await cancelChallan(ch.id)
  }

  // ── 22. Rework of goods with no stickers at all: still back by quantity ──
  {
    const catName = 'ZZTEST JW No Stickers'
    const cat =
      (await prisma.itemCategory.findUnique({ where: { name: catName }, select: { id: true } })) ??
      (await prisma.itemCategory.create({ data: { name: catName, trackPackages: false }, select: { id: true } }))
    await prisma.itemCategory.update({ where: { id: cat.id }, data: { trackPackages: false, isActive: true } })
    const pcs = await prisma.uOM.findFirstOrThrow({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
    const plainName = 'ZZTEST JW Plain Panel'
    let plain = (await prisma.item.findFirst({ where: { name: plainName }, select: { id: true } }))?.id
    if (!plain) {
      const made = await call('POST', '/masters/items', { name: plainName, categoryId: cat.id, uomId: pcs.id })
      plain = made.body?.data?.id as string | undefined
      if (!plain) check('22. a ZZTEST item with no stickers made', false, [made.status, made.body?.message])
    }
    if (plain) {
      const have = (await prisma.$queryRaw<{ qty: number }[]>`select coalesce(sum("inQty" - "outQty"), 0)::float8 qty from ld_erp.stock_ledger where "itemId" = ${plain} and "warehouseId" = ${store.id} and ownership = 'OWNED' and "sizeId" is null and "brandId" is null and grade = 'A'`)[0].qty
      const adj = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: 'ZZTEST plain panels for the step B checks', lines: [{ itemId: plain, countedQty: round3(have + 50), unitRate: 20 }] })
      if (adj.body?.data?.id) await approverCall('POST', `/inventory/adjustments/${adj.body.data.id}/approve`, {})
      const out = await call('POST', JW, { fromWarehouseId: store.id, jobWorkerId: A.id, operationId: emb.id, fifoReason: 'Matching lot or shade', lines: [{ itemId: plain, qty: 50 }] })
      if (out.body?.data?.status === 'PENDING_APPROVAL') await approverCall('POST', `${JW}/${out.body.data.id}/approve`, {})
      const c = okay(out) ? out.body.data : null
      const rolls = c ? await prisma.jobWorkChallanRoll.count({ where: { line: { challanId: c.id } } }) : -1
      const back = c ? await call('POST', RCV, { jobWorkerId: A.id, theirChallanNo: `ZZB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: [{ orderLineId: c.lines[0].orderLineId, receivedQty: 50, warehouseId: store.id }] }) : out
      const rec = receiptOf(back)
      const rl = rec ? await lineOf(rec) : null
      const q = rl ? await call('POST', `${RCV}/inspections`, { returnId: rec, requestId: rid(), lines: [{ returnLineId: rl.id, inspectedQty: 50, passedQty: 40, reworkQty: 10, checks: checksOk }] }) : back
      const rw = okay(q) && rl ? await call('POST', `${RCV}/${rec}/rework`, { requestId: rid(), lines: [{ returnLineId: rl.id, qty: 10 }] }) : q
      const rwLine = okay(rw) ? await prisma.jobWorkChallanLine.findFirstOrThrow({ where: { challanId: rw.body.data.id }, select: { id: true, _count: { select: { rolls: true } } } }) : null
      check('22. goods with no stickers: sent, back and inspected by quantity; 10 go back for rework with no stickers', rolls === 0 && okay(back) && okay(q) && okay(rw) && rwLine?._count.rolls === 0, [out.status, out.body?.message, rolls, back.status, back.body?.message, q.status, q.body?.message, rw.status, rw.body?.message])
      if (rwLine && c) {
        const rb = await call('POST', RCV, { jobWorkerId: A.id, theirChallanNo: `ZZB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, requestId: rid(), lines: [{ orderLineId: c.lines[0].orderLineId, challanLineId: rwLine.id, receivedQty: 10, warehouseId: store.id }] })
        check('22. …and the rework comes back by quantity, as before', okay(rb) && rb.body?.data?.receipts?.[0]?.challanNumber === rw.body.data.challanNumber, [rb.status, rb.body?.code, rb.body?.message])
        if (okay(rb)) await cancelReceipt(receiptOf(rb)!)
        await cancelChallan(rw.body.data.id)
      }
      if (okay(q)) await call('PATCH', `${RCV}/inspections/${q.body.data.id}/cancel`, { reason: 'ZZTEST step B: undo the inspection' })
      if (rec) await cancelReceipt(rec)
      if (c) await cancelChallan(c.id)
    }
  }

  // ── 23. Sent on by count with a short held there: the short goes on too, and comes back on the cancel ──
  {
    // Its own cloth, so sending on oldest first can only reach this case's line.
    const clothC =
      (await prisma.item.findFirst({ where: { name: 'ZZTEST Roll Fabric C' }, select: { id: true } }))?.id ??
      ((await call('POST', '/masters/items', { name: 'ZZTEST Roll Fabric C', categoryId: like.categoryId, uomId: like.uomId })).body?.data?.id as string)
    const [r] = await makeRolls([100], undefined, clothC)
    const ch = await send([r], { item: clothC })
    const unitA = await unitStore(ch.id)
    const back = await receive(ch.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 97, wholeRoll: true, shortQty: 3 }] })
    const [l0] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    check('23. a roll back 3 short: nothing open there, 3 short held, 3 still out', okay(back) && l0.open.length === 0 && l0.shortHeld === 3 && l0.pending === 3, [back.status, back.body?.message, { open: l0.open.length, short: l0.shortHeld, pending: l0.pending }])
    const on = await call('POST', JW, { fromWarehouseId: unitA, fromJobWorkerId: A.id, jobWorkerId: B.id, operationId: emb.id, lines: [{ itemId: clothC, qty: 3, byCountReason: 'CANT_TELL' }] })
    if (on.body?.data?.status === 'PENDING_APPROVAL') await approverCall('POST', `${JW}/${on.body.data.id}/approve`, {})
    const [l1] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
    check('23. …the 3 sent on by count: the short is cleared with it, nothing still out, the balance rule holds', okay(on) && l1.shortHeld === 0 && l1.pending === 0 && (await balanced([ch.lineId])), [on.status, on.body?.message, { short: l1.shortHeld, pending: l1.pending }])
    if (okay(on)) {
      const c = await cancelChallan(on.body.data.id)
      const [l2] = [...(await prisma.$transaction((tx) => stickerLines(tx, [ch.lineId]))).values()]
      check('23. …cancelled: the 3 short held there again, the balance rule holds', okay(c) && l2.shortHeld === 3 && l2.pending === 3 && (await balanced([ch.lineId])), [c.status, c.body?.message, { short: l2.shortHeld, pending: l2.pending }])
    }
    if (okay(back)) await cancelReceipt(receiptOf(back)!)
    await cancelChallan(ch.id)
  }

  // ── 24. The same sticker short on two challans at once: held, cleared and cancelled on each, never touching the other ──
  for (const twoWorkers of [true, false]) {
    const name = twoWorkers ? '24a' : '24b'
    const w2 = twoWorkers ? B : A
    // Washing (ZZJWWSH) needs no inspection: the roll is usable again the moment it is back, so it can go straight out again.
    const [r] = await makeRolls([100])
    const ch1 = await send([r], { op: wash.id })
    const back1 = await receive(ch1.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 97, wholeRoll: true, shortQty: 3 }] })
    const g1 = async () => [...(await prisma.$transaction((tx) => stickerLines(tx, [ch1.lineId]))).values()][0]
    const l1a = await g1()
    check(
      `${name}. a roll back 3 short at ${A.name}: 3 short held, 3 still out, the balance rule holds`,
      okay(back1) && l1a.shortHeld === 3 && l1a.pending === 3 && (await balanced([ch1.lineId])),
      [back1.status, back1.body?.message, { short: l1a.shortHeld, pending: l1a.pending }, await gaps([ch1.lineId])],
    )
    // The same sticker (now 97) sent again — to another job worker for 24a, or to the same one a second time for 24b.
    const ch2 = await send([{ id: r.id, qty: 97 }], { worker: w2, op: wash.id })
    const back2 = await receive(ch2.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 95, wholeRoll: true, shortQty: 2 }] }, {}, w2)
    const g2 = async () => [...(await prisma.$transaction((tx) => stickerLines(tx, [ch2.lineId]))).values()][0]
    const [l1b, l2a] = await Promise.all([g1(), g2()])
    check(
      `${name}. …sent again to ${w2.name} and back 2 short: 2 short held there, and ${A.name}'s 3 untouched`,
      okay(back2) && l2a.shortHeld === 2 && l2a.pending === 2 && l1b.shortHeld === 3 && l1b.pending === 3 && (await balanced([ch1.lineId, ch2.lineId])),
      [back2.status, back2.body?.message, { ch1: { short: l1b.shortHeld, pending: l1b.pending }, ch2: { short: l2a.shortHeld, pending: l2a.pending } }, await gaps([ch1.lineId, ch2.lineId])],
    )
    // Cleared ch1-then-ch2 for 24a, ch2-then-ch1 for 24b — either order, clearing one never changes the other.
    const clearCh1 = () => receive(ch1.orderLineId, { shorts: [{ challanLineId: ch1.lineId, qty: 3, as: 'LOSS', reasonId: lossReason.id }] }, {}, A)
    const clearCh2 = () => receive(ch2.orderLineId, { shorts: [{ challanLineId: ch2.lineId, qty: 2, as: 'LOST', reasonId: lossReason.id }] }, {}, w2)
    const [firstCh, firstQty, secondCh, secondQty] = twoWorkers ? [ch1, 3, ch2, 2] : [ch2, 2, ch1, 3]
    // Cleared one at a time — not both at once — so "the other untouched" is checked before the second clear runs.
    const clearFirst = twoWorkers ? await clearCh1() : await clearCh2()
    let [l1c, l2b] = await Promise.all([g1(), g2()])
    check(
      `${name}. …${firstQty} short on ${firstCh.number} cleared first: nothing still out there, the other line untouched`,
      okay(clearFirst) &&
        (twoWorkers ? l1c.shortHeld === 0 && l1c.pending === 0 && l2b.shortHeld === 2 && l2b.pending === 2 : l2b.shortHeld === 0 && l2b.pending === 0 && l1c.shortHeld === 3 && l1c.pending === 3) &&
        (await balanced([ch1.lineId, ch2.lineId])),
      [clearFirst.status, clearFirst.body?.message, { ch1: { short: l1c.shortHeld, pending: l1c.pending }, ch2: { short: l2b.shortHeld, pending: l2b.pending } }, await gaps([ch1.lineId, ch2.lineId])],
    )
    const clearSecond = twoWorkers ? await clearCh2() : await clearCh1()
    ;[l1c, l2b] = await Promise.all([g1(), g2()])
    check(
      `${name}. …then ${secondQty} short on ${secondCh.number} cleared too: nothing still out on either, the balance rule holds on both`,
      okay(clearSecond) && l1c.shortHeld === 0 && l1c.pending === 0 && l2b.shortHeld === 0 && l2b.pending === 0 && (await balanced([ch1.lineId, ch2.lineId])),
      [clearSecond.status, clearSecond.body?.message, { ch1: { short: l1c.shortHeld, pending: l1c.pending }, ch2: { short: l2b.shortHeld, pending: l2b.pending } }, await gaps([ch1.lineId, ch2.lineId])],
    )
    // Cancelled in reverse — strictly the order things happened, newest first: the clearing
    // receipts, then ch2's receipt and challan (ch2 happened after back1, so it must be undone
    // before back1 can be), then back1, then ch1's own challan.
    if (okay(clearSecond)) {
      const c = await cancelReceipt(receiptOf(clearSecond)!)
      const secondLine = await (secondCh.id === ch1.id ? g1() : g2())
      check(`${name}. …the second clearing cancelled: ${secondCh.number}'s short held again, the other untouched`, okay(c) && secondLine.shortHeld === secondQty && secondLine.pending === secondQty && (await balanced([ch1.lineId, ch2.lineId])), [c.status, c.body?.message, secondLine])
    }
    if (okay(clearFirst)) {
      const c = await cancelReceipt(receiptOf(clearFirst)!)
      const firstLine = await (firstCh.id === ch1.id ? g1() : g2())
      check(`${name}. …the first clearing cancelled too: its short held again`, okay(c) && firstLine.shortHeld === firstQty && firstLine.pending === firstQty && (await balanced([ch1.lineId, ch2.lineId])), [c.status, c.body?.message, firstLine])
    }
    if (okay(back2)) await cancelReceipt(receiptOf(back2)!)
    await cancelChallan(ch2.id)
    if (okay(back1)) await cancelReceipt(receiptOf(back1)!)
    await cancelChallan(ch1.id)
    check(`${name}. …all cancelled: the balance rule holds on both`, await balanced([ch1.lineId, ch2.lineId]), await gaps([ch1.lineId, ch2.lineId]))
  }

  // ── 25. A roll fully back in the same store it left from, sent out again: not blocked as "still on" its old challan ──
  {
    // Washing needs no inspection: the roll is usable again, and free to pick, the moment it is back.
    const [r] = await makeRolls([100])
    const ch1 = await send([r], { op: wash.id })
    const back1 = await receive(ch1.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    const p1 = await pkg(r.id)
    check('25. a whole roll back with nothing short: in the store again, ch1 fully settled', okay(back1) && p1.status === 'IN_STOCK' && p1.warehouseId === store.id, [back1.status, back1.body?.message, p1])
    // ch1 is still not cancelled, and still names this exact packageId on its own job_work_challan_roll row —
    // sending it out again, from the very same store, must not be refused as "already on JW-… , not yet moved".
    const ch2 = await send([{ id: r.id, qty: 100 }], { op: wash.id })
    check('25. …sent out again from the same store: not refused as still on the old challan', !!ch2.id && !!ch2.number, ch2)
    const back2 = await receive(ch2.orderLineId, { rolls: [{ packageId: r.id, as: 'PROCESSED', backQty: 100, wholeRoll: true }] })
    check('25. …and comes back again, cleanly', okay(back2), [back2.status, back2.body?.message])
    if (okay(back2)) await cancelReceipt(receiptOf(back2)!)
    if (okay(back1)) await cancelReceipt(receiptOf(back1)!)
    await cancelChallan(ch2.id)
    await cancelChallan(ch1.id)
  }

  // ── B8 on every by-sticker receipt line of the database ──
  {
    const all = await b8Faults()
    check(`B8 on every by-sticker receipt line in the database (${all.checked ?? 0} lines): its figures are what its stickers say`, all.length === 0, all.slice(0, 12))
  }

  // ── The bystanders after every case and cancel: untouched ──
  {
    const left = await prisma.stockPackage.findMany({ where: { id: { in: bystanders } }, select: { code: true, status: true, qty: true, grade: true, warehouseId: true } })
    const moved = await prisma.stockPackageMove.count({ where: { packageId: { in: bystanders }, createdAt: { gte: startedAt } } })
    check(
      'the older rolls of the same cloth in the store (one usable, one to inspect) untouched by every case and cancel',
      moved === 0 && left.length === 2 && left.every((p) => p.status === 'IN_STOCK' && Number(p.qty) === 50 && p.warehouseId === store.id),
      [moved, left],
    )
  }

}

async function main() {
  try {
    await phaseB()
  } catch (e) {
    fail++
    console.log(`FAIL  step B stopped: ${(e as Error).message}`)
  } finally {
    console.log(`\n${pass} passed, ${fail} failed`)
    await prisma.$disconnect()
    if (fail) process.exitCode = 1
  }
}
if (process.argv[1]?.replace(/\\/g, '/').endsWith('check-job-work-rolls-back.ts')) void main()
export const resultsB = () => ({ pass, fail })
