/**
 * Preview before save, by a dry run (15 Dec 2026,
 * docs/superpowers/specs/2026-12-15-preview-before-save-design.md): a form
 * whose printout the server builds from more than the form holds asks the
 * server for its sheet — the real save runs inside a transaction that is then
 * rolled back. Checks that nothing is kept: no document, no stock moved, no
 * number taken; that the sheet says what the save would make; and that what
 * the save would refuse is refused.
 *
 *   POST /api/sales/challans/preview
 *
 * Reads the local test copy only (refuses any other database). Writes only a
 * ZZTEST role and user for the permission case (deleted after) and, once, a
 * ZZTEST job worker it keeps.
 *
 *   DATABASE_URL=<test copy> E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5108/api \
 *     npx tsx ../../tools/check-preview-dry-run.ts
 */
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { previewNumbers } from '../packages/shared/src/previewNumber'

const API = (process.env.E2E_API || 'http://localhost:5108/api').replace(/\/+$/, '')
if (!/localhost:5433\/lderp_(register|demo)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing to run: DATABASE_URL is not a local test copy.')
  process.exit(2)
}
const prisma = new PrismaClient()
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — ${JSON.stringify(got).slice(0, 400)}`}`)
}

let token = ''
async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

/** What a dry run must leave as it found: the documents, the stock, the counters. */
async function counts(itemId: string) {
  const [challans, movements, series] = await Promise.all([
    prisma.deliveryChallan.count(),
    prisma.stockLedger.count({ where: { itemId } }),
    prisma.numberSeries.findMany({ where: { docType: 'DC' }, select: { id: true, lastNumber: true } }),
  ])
  return JSON.stringify({ challans, movements, series })
}

/**
 * A job worker of the test copy's own (none there is marked one): made once,
 * kept, in the mill's state so no e-way bill is asked for a small send.
 */
async function zzJobWorker() {
  const name = 'ZZTEST Preview Job Worker'
  return (
    (await prisma.supplier.findFirst({ where: { name }, select: { id: true } })) ??
    prisma.supplier.create({ data: { code: 'ZZTEST-PJW', name, category: 'FABRIC', isJobWorker: true, state: 'Maharashtra', stateCode: '27' }, select: { id: true } })
  )
}

async function main() {
  // Several numbers the save would give, on a preview: said once, with how many (16 Dec 2026) — real numbers listed as before.
  check('several numbers still to be given read "Assigned on save (2 receipts)", once', previewNumbers(['Assigned on save', 'Assigned on save'], 'receipts') === 'Assigned on save (2 receipts)', previewNumbers(['Assigned on save', 'Assigned on save'], 'receipts'))
  check('…one reads "Assigned on save", and given numbers are listed', previewNumbers(['Assigned on save'], 'receipts') === 'Assigned on save' && previewNumbers(['JWR-1', 'JWR-2'], 'receipts') === 'JWR-1, JWR-2', [previewNumbers(['Assigned on save'], 'receipts'), previewNumbers(['JWR-1', 'JWR-2'], 'receipts')])
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })
  token = ((await login.json()) as { accessToken?: string }).accessToken ?? ''

  // An order with pieces in the store, never a VHAGAR or ZZTEST customer's.
  const waiting = ((await call('GET', '/sales/challans/waiting')).body?.data ?? []) as any[]
  let order: any = null
  let line: any = null
  let prep: any = null
  for (const o of waiting.filter((x) => !/VHAGAR|ZZTEST/i.test(x.customer?.name ?? ''))) {
    prep = (await call('GET', `/sales/challans/prepare?soId=${o.id}`)).body?.data
    line = prep?.lines.find((l: any) => l.sizes?.some((z: any) => z.inStock >= 2)) ?? null
    if (line) {
      order = o
      break
    }
  }
  if (!order) throw new Error('No order with pieces in the store on the test copy')
  const size = line.sizes.find((z: any) => z.inStock >= 2)
  const body = {
    soId: order.id,
    warehouseId: prep.warehouseId,
    notes: 'ZZTEST dry run',
    lines: [{ soLineId: line.soLineId, sizes: [{ sizeId: size.sizeId, qty: 2 }] }],
  }

  const before = await counts(line.item.id)
  const dispatched = await call('POST', '/sales/challans/preview', { ...body, dispatch: true })
  const after = await counts(line.item.id)
  const sheet = dispatched.body?.data
  // Pieces carrying stickers go only once scanned onto a saved draft: the save refuses them, so the preview does too.
  if (dispatched.status === 200) {
    check('a dispatch preview returns the sheet: dispatched, its number left to the save', sheet?.challan?.status === 'DISPATCHED' && sheet?.challan?.dcNumber === null && sheet?.challan?.so?.soNumber === order.soNumber, { st: sheet?.challan?.status, no: sheet?.challan?.dcNumber })
  } else {
    check('a dispatch preview the save would refuse is refused in the words of the save', dispatched.status >= 400 && dispatched.status < 500 && !!dispatched.body?.message, { status: dispatched.status, msg: dispatched.body?.message })
    console.log(`      (refused: ${dispatched.body?.message})`)
  }
  check('nothing is kept: no challan, no stock moved, no number taken', before === after, { before, after })

  const draft = await call('POST', '/sales/challans/preview', body)
  const d = draft.body?.data
  check('a draft preview returns the sheet: banded as a draft, its number left to the save', draft.status === 200 && d?.challan?.status === 'DRAFT' && d?.challan?.dcNumber === null && d?.challan?.so?.soNumber === order.soNumber, { status: draft.status, msg: draft.body?.message, st: d?.challan?.status })
  check('the sheet carries the pieces and their value, as the printout does', d?.challan?.lines?.length === 1 && Number(d.challan.lines[0].qty) === 2 && typeof d.value === 'number' && d.value > 0 && !!d.valueInWords, { lines: d?.challan?.lines?.length, value: d?.value })
  check('…and keeps nothing either', (await counts(line.item.id)) === before, {})

  const refused = await call('POST', '/sales/challans/preview', { ...body, lines: [{ soLineId: line.soLineId, sizes: [{ sizeId: size.sizeId, qty: 1_000_000 }] }], dispatch: true })
  check('what the save would refuse, the preview refuses (more than the store holds)', refused.status >= 400 && refused.status < 500 && !!refused.body?.message, { status: refused.status, msg: refused.body?.message })
  check('…and the refusal keeps nothing', (await counts(line.item.id)) === before, {})

  // Rights on Sales Orders only — none on Delivery Challan — run no challan, even rolled back.
  {
    const stamp = Date.now().toString().slice(-6)
    const password = randomBytes(12).toString('hex')
    const perms = await Promise.all(
      ['view', 'create'].map((action) => prisma.permission.upsert({ where: { module_action: { module: 'sales.orders', action } }, update: {}, create: { module: 'sales.orders', action } })),
    )
    const role = await prisma.role.create({ data: { name: `ZZTEST challan preview ${stamp}`, permissions: { create: perms.map((p) => ({ permissionId: p.id })) } } })
    const user = await prisma.user.create({ data: { name: `ZZTEST challan preview ${stamp}`, email: `zztest.cp.${stamp}@example.test`, passwordHash: await bcrypt.hash(password, 10), roleId: role.id } })
    try {
      const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email, password }) })
      const t = ((await login.json()) as { accessToken?: string }).accessToken ?? ''
      const r = await fetch(`${API}/sales/challans/preview`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` }, body: JSON.stringify(body) })
      check('without a right on Delivery Challan (only on Sales Orders), a challan preview is refused', !!t && r.status === 403, { login: !!t, status: r.status })
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
      await prisma.role.delete({ where: { id: role.id } })
    }
  }

  const missing = await call('POST', '/sales/challans/preview', { ...body, id: 'nope' })
  check('a draft that does not exist is 404', missing.status === 404, { status: missing.status })

  // The print page reads the same function.
  const last = (await call('GET', '/sales/challans?limit=1')).body?.data?.[0]
  const print = last ? await call('GET', `/sales/challans/${last.id}/print`) : null
  check('the print page still answers', !!print && print.status === 200 && print.body?.data?.challan?.dcNumber === last.dcNumber, { status: print?.status })

  // ── Credit note: an amount-only credit on a recent invoice ──
  const invoices = ((await call('GET', '/sales/invoices?limit=40')).body?.data ?? []) as any[]
  const inv = invoices.find((i) => i.status !== 'CANCELLED' && !/VHAGAR|ZZTEST/i.test(i.customer?.name ?? ''))
  const invLine = (await call('GET', `/sales/credit-notes/prepare?invoiceId=${inv.id}`)).body?.data?.lines?.[0]
  const noteState = async () =>
    JSON.stringify({
      notes: await prisma.creditNote.count(),
      series: await prisma.numberSeries.findMany({ where: { docType: 'CN' }, select: { id: true, lastNumber: true } }),
      invoice: await prisma.salesInvoice.findUnique({ where: { id: inv.id }, select: { creditedAmount: true, balanceAmount: true, status: true } }),
    })
  const cnBefore = await noteState()
  const cn = await call('POST', '/sales/credit-notes/preview', { invoiceId: inv.id, type: 'ADJUSTMENT', reason: 'ZZTEST dry run', lines: [{ invoiceLineId: invLine?.invoiceLineId, amount: 10 }] })
  const n = cn.body?.data?.note
  check('a credit note preview returns its sheet: against the invoice, its number left to the save', cn.status === 200 && n?.noteNumber === null && n?.invoice?.invoiceNumber === inv.invoiceNumber && Number(n?.totalAmount) > 0 && n?.reason === 'ZZTEST dry run', { status: cn.status, msg: cn.body?.message, no: n?.noteNumber, total: n?.totalAmount })
  check('nothing is kept: no note, no number, the invoice owes what it did', (await noteState()) === cnBefore, { before: cnBefore, after: await noteState() })
  const cnRefused = await call('POST', '/sales/credit-notes/preview', { invoiceId: inv.id, type: 'ADJUSTMENT', reason: 'ZZTEST dry run', lines: [{ invoiceLineId: invLine?.invoiceLineId, amount: 100_000_000 }] })
  check('a credit the save would refuse (more than the line) is refused, and keeps nothing', cnRefused.status >= 400 && cnRefused.status < 500 && !!cnRefused.body?.message && (await noteState()) === cnBefore, { status: cnRefused.status, msg: cnRefused.body?.message })

  // ── Payment receipt: ₹1 in cash, kept on account ──
  const receiptState = async () =>
    JSON.stringify({
      receipts: await prisma.paymentReceipt.count(),
      series: await prisma.numberSeries.findMany({ where: { docType: 'RCPT' }, select: { id: true, lastNumber: true } }),
    })
  const rcBefore = await receiptState()
  const rc = await call('POST', '/sales/receipts/preview', { customerId: inv.customerId ?? inv.customer?.id, mode: 'CASH', amount: 1, notes: 'ZZTEST dry run', allocations: [] })
  const r = rc.body?.data?.receipt
  check('a receipt preview returns its sheet: the customer and the amount, its number left to the save', rc.status === 200 && r?.receiptNumber === null && Number(r?.amount) === 1 && !!r?.customer?.name && !!rc.body?.data?.amountInWords, { status: rc.status, msg: rc.body?.message, no: r?.receiptNumber })
  check('nothing is kept: no receipt, no number', (await receiptState()) === rcBefore, { before: rcBefore, after: await receiptState() })
  const rcRefused = await call('POST', '/sales/receipts/preview', { customerId: inv.customerId ?? inv.customer?.id, mode: 'NEFT', amount: 1, bankAccountId: 'nope', referenceNo: 'ZZ', allocations: [] })
  check('a receipt the save would refuse (no such account) is refused, and keeps nothing', rcRefused.status >= 400 && rcRefused.status < 500 && !!rcRefused.body?.message && (await receiptState()) === rcBefore, { status: rcRefused.status, msg: rcRefused.body?.message })

  // ── Customer return: 1 unit of a customer's own material sent back ──
  const held = (((await call('GET', '/inventory/customer-grn/lines')).body?.held ?? []) as any[]).find((x) => x.qty - (x.onHold ?? 0) >= 1 && !/VHAGAR|ZZTEST/i.test(x.customerName ?? ''))
  const returnState = async () =>
    JSON.stringify({
      returns: await prisma.customerMaterialReturn.count(),
      movements: await prisma.stockLedger.count({ where: { itemId: held.itemId } }),
      series: await prisma.numberSeries.findMany({ where: { docType: 'CMR' }, select: { id: true, lastNumber: true } }),
    })
  const crBefore = await returnState()
  const crBody = { customerId: held.customerId, warehouseId: held.warehouseId, reason: 'LEFTOVER', notes: 'ZZTEST dry run', lines: [{ itemId: held.itemId, qty: 1 }] }
  const cr = await call('POST', '/inventory/customer-return/preview', crBody)
  const doc = cr.body?.data?.doc
  check('a customer return preview returns its sheet: the customer and the item, its number left to the save', cr.status === 200 && doc?.returnNumber === null && doc?.customer?.name === held.customerName && doc?.lines?.[0]?.item?.code === held.itemCode, { status: cr.status, msg: cr.body?.message, no: doc?.returnNumber })
  check('nothing is kept: no return, no material moved, no number', (await returnState()) === crBefore, { before: crBefore, after: await returnState() })
  const crRefused = await call('POST', '/inventory/customer-return/preview', { ...crBody, lines: [{ itemId: held.itemId, qty: 1_000_000 }] })
  check('a return the save would refuse (more than we hold) is refused, and keeps nothing', crRefused.status >= 400 && crRefused.status < 500 && !!crRefused.body?.message && (await returnState()) === crBefore, { status: crRefused.status, msg: crRefused.body?.message })

  // ── Job Work In receipt: a new draft, an edited draft, a hand-over refused ──
  {
    const rows = ((await call('GET', '/inventory/customer-grn/lines')).body?.data ?? []) as any[]
    const row = rows.find((r) => !/VHAGAR|ZZTEST/i.test(r.customerName ?? '') && r.itemId && r.warehouseId && r.customerId)
    const grnState = async () =>
      JSON.stringify({
        receipts: await prisma.customerGRN.count(),
        lots: await prisma.lot.count(),
        series: await prisma.numberSeries.findMany({ where: { docType: { in: ['CGRN', 'JWLOT'] } }, select: { id: true, lastNumber: true } }),
      })
    const today = new Date().toISOString().slice(0, 10)
    const grnBody = (qty: number, action: 'DRAFT' | 'SUBMIT') => ({
      customerId: row.customerId, warehouseId: row.warehouseId, challanNumber: 'ZZTEST-DRY', challanDate: today, notes: 'ZZTEST dry run',
      lines: [{ itemId: row.itemId, challanQty: qty, receivedQty: qty, rolls: [] }], action,
    })
    const grnBefore = await grnState()
    const g = await call('POST', '/inventory/customer-grn/preview', grnBody(10, 'DRAFT'))
    const gd = g.body?.data?.doc
    check('a new receipt preview returns its sheet: its number and lot numbers "Assigned on save"', g.status === 200 && gd?.grnNumber === 'Assigned on save' && (!gd?.lotNo || gd.lotNo === 'Assigned on save') && gd?.lines?.length === 1 && gd.lines.every((l: any) => !l.lot || l.lot.lotNumber === 'Assigned on save'), { status: g.status, msg: g.body?.message, no: gd?.grnNumber, lot: gd?.lotNo, lines: gd?.lines?.map((l: any) => l.lot?.lotNumber) })
    check('nothing is kept: no receipt, no lot, no number', (await grnState()) === grnBefore, { before: grnBefore, after: await grnState() })
    const refusedGrn = await call('POST', '/inventory/customer-grn/preview', grnBody(10, 'SUBMIT'))
    check('a hand-over the save would refuse (Lot Configuration not done) is refused, and keeps nothing', refusedGrn.status >= 400 && refusedGrn.status < 500 && !!refusedGrn.body?.message && (await grnState()) === grnBefore, { status: refusedGrn.status, msg: refusedGrn.body?.message })
    // An edited draft: its own number, the content as edited, nothing changed on the saved draft.
    const made = await call('POST', '/inventory/customer-grn', grnBody(10, 'DRAFT'))
    const draftId = made.body?.data?.id
    try {
      const afterMade = await grnState()
      const e = await call('POST', '/inventory/customer-grn/preview', { id: draftId, ...grnBody(12, 'DRAFT') })
      const ed = e.body?.data?.doc
      check("an edited draft's preview shows its own number and the edited figures", e.status === 200 && ed?.grnNumber === made.body?.data?.grnNumber && Number(ed?.lines?.[0]?.receivedQty) === 12, { status: e.status, msg: e.body?.message, no: ed?.grnNumber, qty: ed?.lines?.[0]?.receivedQty })
      const still = await prisma.customerGRNLine.findFirst({ where: { grnId: draftId }, select: { receivedQty: true } })
      check('…and the saved draft is as it was', (await grnState()) === afterMade && Number(still?.receivedQty) === 10, { qty: still?.receivedQty })
    } finally {
      if (draftId) {
        const d = await call('DELETE', `/inventory/customer-grn/${draftId}`, { reason: 'ZZTEST dry run' })
        if (d.status >= 400) console.log('      (clean-up of the test draft:', d.body?.message, ')')
      }
    }
  }

  // ── Send out: our own poplin, a whole stickered roll, to a job worker for washing, on a new (Quick) order ──
  {
    const [poplin, worker, wash] = await Promise.all([
      prisma.item.findFirst({ where: { code: 'FAB-COT-001' }, select: { id: true } }),
      zzJobWorker(),
      prisma.operation.findFirst({ where: { code: 'OP-WSH' }, select: { id: true } }),
    ])
    if (!poplin || !worker || !wash) throw new Error('Test copy is missing FAB-COT-001 or Washing')
    // The oldest roll, whole: no part of it is cut off, so no new sticker code is taken.
    const older = await prisma.stockPackage.findFirst({ where: { itemId: poplin.id, status: 'IN_STOCK', ownership: 'OWNED', brandId: null }, orderBy: { createdAt: 'asc' } })
    if (!older) throw new Error('Test copy needs a roll of FAB-COT-001 in stock')
    const jwState = async () =>
      JSON.stringify({
        challans: await prisma.jobWorkChallan.count(),
        orders: await prisma.jobWorkOrder.count(),
        stores: await prisma.warehouse.count(),
        movements: await prisma.stockLedger.count({ where: { itemId: poplin.id } }),
        rolls: await prisma.stockPackage.findMany({ where: { id: older.id }, select: { status: true, qty: true, warehouseId: true } }),
        series: await prisma.numberSeries.findMany({ where: { docType: { in: ['JW', 'JWO'] } }, select: { id: true, lastNumber: true } }),
      })
    const sendBody = (roll: typeof older, qty = Number(roll.qty)) => ({
      jobWorkerId: worker.id, operationId: wash.id, fromWarehouseId: roll.warehouseId!, notes: 'ZZTEST dry run',
      lines: [{ itemId: poplin.id, qty, rolls: [{ packageId: roll.id, qty }] }],
    })
    const jwBefore = await jwState()
    const s = await call('POST', '/inventory/job-work/preview', sendBody(older))
    const c = s.body?.data?.challan
    check("a send-out preview returns the challan: its number and its new order's number \"Assigned on save\"", s.status === 200 && c?.challanNumber === 'Assigned on save' && (!c?.order || c.order.orderNumber === 'Assigned on save') && c?.lines?.length === 1 && Number(c.lines[0].qty) === Number(older.qty) && c.lines[0].rolls?.[0]?.barcode === (older.barcode ?? older.code), { status: s.status, msg: s.body?.message, no: c?.challanNumber, order: c?.order?.orderNumber, roll: c?.lines?.[0]?.rolls?.[0]?.barcode })
    check('…sent, not waiting: the goods would leave on this challan', c?.status === 'SENT', { status: c?.status })
    check('nothing is kept: no challan, no order, no store, no stock moved, no roll moved, no number', (await jwState()) === jwBefore, { before: jwBefore, after: await jwState() })
    const over = await call('POST', '/inventory/job-work/preview', sendBody(older, 1_000_000))
    check('a send-out the save would refuse (more than the roll holds) is refused, and keeps nothing', over.status >= 400 && over.status < 500 && !!over.body?.message && (await jwState()) === jwBefore, { status: over.status, msg: over.body?.message })
  }

  // ── Job work order: Save changes of a draft ──
  {
    const [worker, wash, poplin] = await Promise.all([
      zzJobWorker(),
      prisma.operation.findFirst({ where: { code: 'OP-WSH' }, select: { id: true } }),
      prisma.item.findFirst({ where: { code: 'FAB-COT-001' }, select: { id: true } }),
    ])
    const orderBody = (qty: number, notes: string) => ({ jobWorkerId: worker.id, operationId: wash!.id, notes, lines: [{ inputItemId: poplin!.id, plannedQty: qty }] })
    const made = await call('POST', '/inventory/job-work/orders', { ...orderBody(10, 'ZZTEST dry run'), release: false, requestId: `zz-dry-${Date.now()}` })
    const draft = made.body?.data
    try {
      if (!draft?.id) throw new Error(`could not make a draft order: ${made.body?.message}`)
      const orderState = async () =>
        JSON.stringify({
          orders: await prisma.jobWorkOrder.count(),
          it: await prisma.jobWorkOrder.findUnique({ where: { id: draft.id }, select: { notes: true, updatedAt: true, lines: { select: { plannedQty: true } } } }),
          series: await prisma.numberSeries.findMany({ where: { docType: 'JWO' }, select: { id: true, lastNumber: true } }),
        })
      const before = await orderState()
      const e = await call('POST', `/inventory/job-work/orders/${draft.id}/preview`, orderBody(12, 'ZZTEST dry run edited'))
      const o = e.body?.data?.order
      check("a draft order's preview shows its own number and the edited order", e.status === 200 && o?.orderNumber === draft.orderNumber && o?.notes === 'ZZTEST dry run edited' && Number(o?.lines?.[0]?.plannedQty) === 12, { status: e.status, msg: e.body?.message, no: o?.orderNumber, notes: o?.notes, qty: o?.lines?.[0]?.plannedQty })
      check('…and the saved draft is as it was, no number taken', (await orderState()) === before, { before, after: await orderState() })
    } finally {
      if (draft?.id) await call('POST', `/inventory/job-work/orders/${draft.id}/cancel`, { reason: 'ZZTEST dry run' })
    }
  }

  // ── Receive back: a whole roll sent for real, then both receive forms previewed; the send is cancelled after ──
  {
    const [worker, wash, poplin] = await Promise.all([
      zzJobWorker(),
      prisma.operation.findFirst({ where: { code: 'OP-WSH' }, select: { id: true } }),
      prisma.item.findFirst({ where: { code: 'FAB-COT-001' }, select: { id: true } }),
    ])
    const roll = await prisma.stockPackage.findFirst({ where: { itemId: poplin!.id, status: 'IN_STOCK', ownership: 'OWNED', brandId: null }, orderBy: { createdAt: 'asc' } })
    const qty = Number(roll!.qty)
    const order = (await call('POST', '/inventory/job-work/orders', { jobWorkerId: worker.id, operationId: wash!.id, release: true, requestId: `zz-rb-${Date.now()}`, notes: 'ZZTEST dry run', lines: [{ inputItemId: poplin!.id, plannedQty: qty }] })).body?.data
    const sendOut = { jobWorkerId: worker.id, orderId: order?.id, fromWarehouseId: roll!.warehouseId, notes: 'ZZTEST dry run', requestId: `zz-rbs-${Date.now()}`, lines: [{ itemId: poplin!.id, qty, rolls: [{ packageId: roll!.id, qty }] }] }
    const sent = order && (await call('POST', '/inventory/job-work', sendOut)).body?.data
    // Stand-ins for a Receive back and a per-challan receive whose answers got lost (16 Dec 2026): their request ids are on record.
    const lostIds = { back: `zz-rbl-${Date.now()}`, one: `zz-rol-${Date.now()}` }
    try {
      if (!sent?.id) throw new Error('could not send the test roll out')
      // A save whose answer got lost, pressed again: the preview says it was saved, rather than refusing the rolls now at the job worker.
      const again = await call('POST', '/inventory/job-work/preview', sendOut)
      check('a Send out pressed again after its save went through is told it was saved (ALREADY_SAVED), not refused', again.status === 409 && again.body?.code === 'ALREADY_SAVED', { status: again.status, body: JSON.stringify(again.body).slice(0, 200) })
      const fresh = await call('POST', '/inventory/job-work/preview', { ...sendOut, requestId: `zz-rbf-${Date.now()}` })
      check('…while the same send with a new request id is previewed as usual (and refused: the roll is out)', fresh.status !== 409, { status: fresh.status, msg: fresh.body?.message })
      await prisma.stockRequest.createMany({ data: [{ id: lostIds.back, kind: 'JOB_WORK_RECEIVE_BACK', result: {} }, { id: lostIds.one, kind: 'JOB_WORK_RETURN', result: {} }] })
      const challan = (await call('GET', `/inventory/job-work/${sent.id}`)).body?.data
      const line = challan.lines[0]
      const rbState = async () =>
        JSON.stringify({
          receipts: await prisma.jobWorkReturn.count(),
          movements: await prisma.stockLedger.count({ where: { itemId: poplin!.id } }),
          challan: await prisma.jobWorkChallan.findUnique({ where: { id: sent.id }, select: { status: true, updatedAt: true } }),
          series: await prisma.numberSeries.findMany({ where: { docType: { in: ['JWR', 'JWB'] } }, select: { id: true, lastNumber: true } }),
        })
      const before = await rbState()
      // The whole roll went out on a sticker (16 Dec 2026, job-work stickers back): received by count,
      // since the dry run only needs a faithful preview of the save, not a real roll-for-roll match.
      const back = (n: number) => ({
        jobWorkerId: worker.id,
        theirChallanNo: 'ZZ-DRY',
        notes: 'ZZTEST dry run',
        lines: [{
          orderLineId: line.orderLineId,
          challanLineId: line.id,
          receivedQty: n,
          warehouseId: roll!.warehouseId,
          stickers: { byCount: { reason: 'CANT_TELL', rolls: [{ qty: n }] } },
        }],
      })
      const r = await call('POST', '/inventory/job-work/receipts/preview', back(qty))
      const rv = r.body?.data?.receive
      check('a Receive back preview returns its sheet: the receive number and every receipt number "Assigned on save"', r.status === 200 && rv?.receiveNumber === 'Assigned on save' && rv?.receipts?.length >= 1 && rv.receipts.every((x: any) => x.returnNumber === 'Assigned on save') && rv.receipts[0].challan?.challanNumber === challan.challanNumber, { status: r.status, msg: r.body?.message, no: rv?.receiveNumber, receipts: rv?.receipts?.map((x: any) => x.returnNumber) })
      check('nothing is kept: no receipt, no stock moved, the challan still out, no number', (await rbState()) === before, { before, after: await rbState() })
      const over = await call('POST', '/inventory/job-work/receipts/preview', back(qty * 100))
      check('a Receive back the save would refuse (far more than went out) is refused, and keeps nothing', over.status >= 400 && over.status < 500 && !!over.body?.message && (await rbState()) === before, { status: over.status, msg: over.body?.message })
      const one = await call('POST', `/inventory/job-work/${sent.id}/returns/preview`, {
        theirChallanNo: 'ZZ-DRY', notes: 'ZZTEST dry run',
        lines: [{ challanLineId: line.id, consumedQty: qty, itemId: poplin!.id, receivedQty: qty, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: roll!.warehouseId }],
      })
      const ov = one.body?.data?.receive
      check("the per-challan receive's preview returns its sheet, its receipt number \"Assigned on save\"", one.status === 200 && ov?.receipts?.length === 1 && ov.receipts[0].returnNumber === 'Assigned on save', { status: one.status, msg: one.body?.message, receipts: ov?.receipts?.map((x: any) => x.returnNumber) })
      check('…and keeps nothing', (await rbState()) === before, { before, after: await rbState() })
      const backAgain = await call('POST', '/inventory/job-work/receipts/preview', { ...back(qty), requestId: lostIds.back })
      check('a Receive back pressed again after its save went through is told it was saved (ALREADY_SAVED)', backAgain.status === 409 && backAgain.body?.code === 'ALREADY_SAVED', { status: backAgain.status, body: JSON.stringify(backAgain.body).slice(0, 200) })
      const oneAgain = await call('POST', `/inventory/job-work/${sent.id}/returns/preview`, {
        theirChallanNo: 'ZZ-DRY', notes: 'ZZTEST dry run', requestId: lostIds.one,
        lines: [{ challanLineId: line.id, consumedQty: qty, itemId: poplin!.id, receivedQty: qty, wastedQty: 0, damagedQty: 0, rejectedQty: 0, warehouseId: roll!.warehouseId }],
      })
      check('…and so is the per-challan receive', oneAgain.status === 409 && oneAgain.body?.code === 'ALREADY_SAVED', { status: oneAgain.status, body: JSON.stringify(oneAgain.body).slice(0, 200) })
    } finally {
      await prisma.stockRequest.deleteMany({ where: { id: { in: [lostIds.back, lostIds.one] } } })
      if (sent?.id) await call('PATCH', `/inventory/job-work/${sent.id}/cancel`, { reason: 'ZZTEST dry run' })
      if (order?.id) await call('POST', `/inventory/job-work/orders/${order.id}/cancel`, { reason: 'ZZTEST dry run' })
    }
  }

  // ── Stock transfer (16 Dec 2026, phase 3): a plain item moved between two stores, previewed; nothing kept ──
  {
    // An item of ours with no rolls or tags, at least 2 in a general store, and another general store to send it to.
    const [spot] = await prisma.$queryRaw<Array<{ itemId: string; warehouseId: string; qty: number }>>`
      SELECT l."itemId", l."warehouseId", SUM(l."inQty" - l."outQty")::float AS qty
      FROM ld_erp.stock_ledger l
      JOIN ld_erp.warehouses w ON w.id = l."warehouseId" AND w.kind IN ('GENERAL', 'RAW_MATERIAL', 'FINISHED_GOODS') AND w."isActive"
      WHERE l.ownership = 'OWNED' AND l."ownerCustomerId" IS NULL AND l."sizeId" IS NULL AND l."brandId" IS NULL AND l.grade = 'A'
        AND NOT EXISTS (SELECT 1 FROM ld_erp.stock_packages k WHERE k."itemId" = l."itemId" AND k."warehouseId" = l."warehouseId" AND k.status = 'IN_STOCK')
        AND NOT EXISTS (SELECT 1 FROM ld_erp.garments g WHERE g."itemId" = l."itemId")
      GROUP BY l."itemId", l."warehouseId" HAVING SUM(l."inQty" - l."outQty") >= 2
      ORDER BY 3 DESC LIMIT 1`
    const to = spot && (await prisma.warehouse.findFirst({ where: { id: { not: spot.warehouseId }, isActive: true, kind: { in: ['GENERAL', 'RAW_MATERIAL', 'FINISHED_GOODS'] }, jobWorkerId: null }, select: { id: true } }))
    if (!spot || !to) throw new Error('Test copy needs a plain item in stock in one store and another store')
    const stnState = async () =>
      JSON.stringify({
        transfers: await prisma.stockTransfer.count(),
        movements: await prisma.stockLedger.count({ where: { itemId: spot.itemId } }),
        series: await prisma.numberSeries.findMany({ where: { docType: 'STN' }, select: { id: true, lastNumber: true } }),
      })
    const move = (qty: number, requestId?: string) => ({ fromWarehouseId: spot.warehouseId, toWarehouseId: to.id, mode: 'DIRECT', notes: 'ZZTEST dry run', lines: [{ itemId: spot.itemId, qty }], ...(requestId ? { requestId } : {}) })
    const before = await stnState()
    const t = await call('POST', '/inventory/transfers/preview', move(1))
    const tv = t.body?.data?.transfer
    check('a stock transfer preview returns its note: the number "Assigned on save", the item and both stores', t.status === 200 && tv?.transferNumber === 'Assigned on save' && tv?.lines?.[0]?.itemId === spot.itemId && tv?.toWarehouse?.id === to.id && !!t.body?.data?.company, { status: t.status, msg: t.body?.message, no: tv?.transferNumber })
    check('nothing is kept: no transfer, no stock moved, no number', (await stnState()) === before, { before, after: await stnState() })
    const over = await call('POST', '/inventory/transfers/preview', move(Math.ceil(spot.qty) + 1000))
    check('a transfer the save would refuse (more than the store holds) is refused, and keeps nothing', over.status >= 400 && over.status < 500 && !!over.body?.message && (await stnState()) === before, { status: over.status, msg: over.body?.message })
    const lostId = `zz-stl-${Date.now()}`
    await prisma.stockRequest.create({ data: { id: lostId, kind: 'STOCK_TRANSFER', result: {} } })
    try {
      const again = await call('POST', '/inventory/transfers/preview', move(1, lostId))
      check('a transfer pressed again after its save went through is told it was saved (ALREADY_SAVED)', again.status === 409 && again.body?.code === 'ALREADY_SAVED', { status: again.status, body: JSON.stringify(again.body).slice(0, 160) })
    } finally {
      await prisma.stockRequest.delete({ where: { id: lostId } })
    }
  }

  // ── Process transfer (16 Dec 2026, phase 3): bundles sent on from the floor to an outside unit, previewed; nothing kept ──
  {
    // A released order with a bundle done at a step whose next step is done outside.
    const worker = await zzJobWorker()
    let found: { moId: string; fromStepId: string; toStepId: string; bundleId: string; qty: number } | null = null
    for (const mo of await prisma.manufacturingOrder.findMany({ where: { status: { notIn: ['DRAFT', 'COMPLETED', 'CLOSED'] } }, select: { id: true }, orderBy: { createdAt: 'asc' }, take: 20 })) {
      const flow = (await call('GET', `/production/orders/${mo.id}/flow`)).body?.data
      for (const step of flow?.steps ?? []) {
        const dest = ((await call('GET', `/production/orders/${mo.id}/destinations?fromStepId=${step.id}`)).body?.data ?? []).find((d: any) => d.next)
        const toStep = dest && flow.steps.find((x: any) => x.id === dest.stepId)
        const ready = dest && Object.entries(dest.caps as Record<string, number>).find(([, n]) => n > 0)
        if (toStep?.execution === 'OUTSOURCED' && ready) { found = { moId: mo.id, fromStepId: step.id, toStepId: toStep.id, bundleId: ready[0], qty: ready[1] }; break }
      }
      if (found) break
    }
    if (!found) throw new Error('Test copy needs a bundle ready to go to a step done outside')
    const ptcState = async () =>
      JSON.stringify({
        transfers: await prisma.processTransfer.count(),
        orders: await prisma.jobWorkOrder.count(),
        events: await prisma.wipEvent.count({ where: { moId: found!.moId } }),
        series: await prisma.numberSeries.findMany({ where: { docType: { in: ['JW', 'JWO'] } }, select: { id: true, lastNumber: true } }),
      })
    const send = (qty: number, clientKey = `zz-ptk-${Date.now()}`) => ({ fromStepId: found!.fromStepId, toStepId: found!.toStepId, vendorId: worker.id, lines: [{ bundleId: found!.bundleId, qty }], notes: 'ZZTEST dry run', clientKey })
    const before = await ptcState()
    const t = await call('POST', `/production/orders/${found.moId}/transfers/preview`, send(found.qty))
    const tv = t.body?.data?.transfer
    check('a process transfer preview returns its challan: the number "Assigned on save", the unit, the pieces', t.status === 200 && tv?.transferNumber === 'Assigned on save' && tv?.vendor?.id === worker.id && tv?.lines?.length === 1 && tv.lines[0].dispatchedQty === found.qty && !!t.body?.data?.company, { status: t.status, msg: t.body?.message, no: tv?.transferNumber })
    const madeOrder = tv?.jobWorkOrder && !(await prisma.jobWorkOrder.findFirst({ where: { orderNumber: tv.jobWorkOrder.orderNumber } }))
    check('…and a job work order the send would make reads "Assigned on save" too (one already open keeps its number)', !tv?.jobWorkOrder || tv.jobWorkOrder.orderNumber === 'Assigned on save' || !madeOrder, { order: tv?.jobWorkOrder?.orderNumber })
    check('nothing is kept: no transfer, no job work order, no floor event, no number', (await ptcState()) === before, { before, after: await ptcState() })
    const over = await call('POST', `/production/orders/${found.moId}/transfers/preview`, send(found.qty + 1000))
    check('a send the save would refuse (more pieces than are ready) is refused, and keeps nothing', over.status >= 400 && over.status < 500 && !!over.body?.message && (await ptcState()) === before, { status: over.status, msg: over.body?.message })
    const sentBefore = await prisma.processTransfer.findFirst({ where: { clientKey: { not: null } }, select: { clientKey: true, moId: true } })
    if (sentBefore?.clientKey) {
      const again = await call('POST', `/production/orders/${sentBefore.moId}/transfers/preview`, { ...send(1, sentBefore.clientKey), fromStepId: found.fromStepId })
      check('a send pressed again after it went through is told it was saved (ALREADY_SAVED)', again.status === 409 && again.body?.code === 'ALREADY_SAVED', { status: again.status, body: JSON.stringify(again.body).slice(0, 160) })
    }
  }

  // ── Material request and its issue (16 Dec 2026, phase 3): the slip previewed; nothing kept ──
  {
    const [spot] = await prisma.$queryRaw<Array<{ itemId: string; warehouseId: string; qty: number }>>`
      SELECT l."itemId", l."warehouseId", SUM(l."inQty" - l."outQty")::float AS qty
      FROM ld_erp.stock_ledger l
      JOIN ld_erp.warehouses w ON w.id = l."warehouseId" AND w.kind = 'GENERAL' AND w."isActive"
      JOIN ld_erp.items i ON i.id = l."itemId" AND i.type IN ('PACKING_MATERIAL', 'CONSUMABLE', 'TRIM')
      WHERE l.ownership = 'OWNED' AND l."ownerCustomerId" IS NULL AND l."sizeId" IS NULL AND l."brandId" IS NULL AND l.grade = 'A'
      GROUP BY l."itemId", l."warehouseId" HAVING SUM(l."inQty" - l."outQty") >= 2
      ORDER BY 3 DESC LIMIT 1`
    const dept = await prisma.department.findFirst({ where: { isActive: true }, select: { id: true }, orderBy: { name: 'asc' } })
    if (!spot || !dept) throw new Error('Test copy needs an accessory in a general store and a department')
    const mrState = async () =>
      JSON.stringify({
        requisitions: await prisma.materialRequisition.count(),
        movements: await prisma.stockLedger.count({ where: { itemId: spot.itemId } }),
        issued: await prisma.materialRequisitionLine.aggregate({ _sum: { issuedQty: true }, where: { itemId: spot.itemId } }),
        series: await prisma.numberSeries.findMany({ where: { docType: 'MR' }, select: { id: true, lastNumber: true } }),
      })
    const asking = (qty: number) => ({ departmentId: dept.id, warehouseId: spot.warehouseId, notes: 'ZZTEST dry run', lines: [{ itemId: spot.itemId, requestedQty: qty }] })
    const before = await mrState()
    const m = await call('POST', '/inventory/requisitions/preview', asking(1))
    const mv = m.body?.data?.mr
    check('a new material request previews its slip: the number "Assigned on save", the item asked', m.status === 200 && mv?.mrNumber === 'Assigned on save' && mv?.lines?.[0]?.itemId === spot.itemId && !!m.body?.data?.company, { status: m.status, msg: m.body?.message, no: mv?.mrNumber })
    check('nothing is kept: no request, no number', (await mrState()) === before, { before, after: await mrState() })
    const none = await call('POST', '/inventory/requisitions/preview', { ...asking(1), lines: [] })
    check('a request the save would refuse (no lines) is refused, and keeps nothing', none.status >= 400 && none.status < 500 && !!none.body?.message && (await mrState()) === before, { status: none.status, msg: none.body?.message })

    // A real request, approved, to issue against; closed after.
    const made = (await call('POST', '/inventory/requisitions', asking(1))).body?.data
    try {
      if (!made?.id) throw new Error('could not make the test request')
      const ok = await call('PATCH', `/inventory/requisitions/${made.id}/approve`, {})
      if (ok.status >= 400) throw new Error(`could not approve the test request: ${ok.body?.message}`)
      const line = made.lines[0]
      const issueState = await mrState()
      const i = await call('POST', `/inventory/requisitions/${made.id}/issue/preview`, { lines: [{ lineId: line.id, issueQty: 1 }] })
      const iv = i.body?.data
      check('an issue previews the slip under the request\'s own number, with what is handed over now', i.status === 200 && iv?.mr?.mrNumber === made.mrNumber && iv?.handovers?.length === 1 && Number(iv.handovers[0].outQty) === 1, { status: i.status, msg: i.body?.message, no: iv?.mr?.mrNumber, handovers: iv?.handovers?.length })
      check('nothing is kept: no stock out, nothing marked issued', (await mrState()) === issueState, { before: issueState, after: await mrState() })
      const short = await call('POST', `/inventory/requisitions/${made.id}/issue/preview`, { lines: [{ lineId: line.id, issueQty: 5 }] })
      check('an issue the save would refuse (more than is owed) is refused, and keeps nothing', short.status >= 400 && short.status < 500 && !!short.body?.message && (await mrState()) === issueState, { status: short.status, msg: short.body?.message })
      const lostId = `zz-mrl-${Date.now()}`
      await prisma.stockRequest.create({ data: { id: lostId, kind: 'MR_ISSUE', result: {} } })
      try {
        const again = await call('POST', `/inventory/requisitions/${made.id}/issue/preview`, { lines: [{ lineId: line.id, issueQty: 1 }], requestId: lostId })
        check('an issue pressed again after it went through is told it was saved (ALREADY_SAVED)', again.status === 409 && again.body?.code === 'ALREADY_SAVED', { status: again.status, body: JSON.stringify(again.body).slice(0, 160) })
      } finally {
        await prisma.stockRequest.delete({ where: { id: lostId } })
      }
    } finally {
      if (made?.id) await call('POST', `/inventory/requisitions/${made.id}/close`, { reason: 'ZZTEST dry run' })
    }
  }

  // ── A floor role, no Inventory rights, previews a send to an outside unit (16 Dec 2026) ──
  // Send out's preview needs the JW letterhead; a floor user may hold only Production.
  {
    const stamp = Date.now().toString().slice(-6)
    const password = randomBytes(12).toString('hex')
    const perms = await Promise.all(
      ['view', 'create'].map((action) => prisma.permission.upsert({ where: { module_action: { module: 'production', action } }, update: {}, create: { module: 'production', action } })),
    )
    const role = await prisma.role.create({ data: { name: `ZZTEST floor only ${stamp}`, permissions: { create: perms.map((p) => ({ permissionId: p.id })) } } })
    const user = await prisma.user.create({ data: { name: `ZZTEST floor only ${stamp}`, email: `zztest.fl.${stamp}@example.test`, passwordHash: await bcrypt.hash(password, 10), roleId: role.id } })
    try {
      const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email, password }) })
      const t = ((await login.json()) as { accessToken?: string }).accessToken ?? ''
      const r = await fetch(`${API}/print-header/JW`, { headers: { authorization: `Bearer ${t}` } })
      check('a role with only Production rights (no Inventory) can still open the JW letterhead for Send out\'s preview', !!t && r.status === 200, { login: !!t, status: r.status })
    } finally {
      await prisma.user.delete({ where: { id: user.id } })
      await prisma.role.delete({ where: { id: role.id } })
    }
  }

  // ── Manufacturing order (17 Dec 2026, no printed sheet — a summary card): previewed; nothing kept ──
  {
    const style = { id: 'cmth8dxgc00kroijjlgedtbsv', sizes: ['cmth89v4e002moijjgegocwv0', 'cmth89vci002ooijj1otoy5u8'] }
    const brandId = 'brand-ld'
    const moState = async () =>
      JSON.stringify({
        orders: await prisma.manufacturingOrder.count(),
        lines: await prisma.mOLine.count(),
        series: await prisma.numberSeries.findMany({ where: { docType: 'MO' }, select: { id: true, lastNumber: true } }),
      })
    const createBody = (release = false) => ({
      brandId,
      purpose: 'STOCK',
      lines: [{ styleId: style.id, color: 'Sky Blue', sizes: [{ sizeId: style.sizes[0], qty: 30 }, { sizeId: style.sizes[1], qty: 20 }] }],
      release,
    })
    const before = await moState()
    const c = await call('POST', '/production/orders/preview', createBody())
    const cv = c.body?.data?.mo
    check('a new manufacturing order previews its summary: the number "Assigned on save", its line, draft (not released)', c.status === 200 && cv?.moNumber === 'Assigned on save' && cv?.totalPlannedQty === 50 && cv?.status === 'DRAFT' && c.body?.data?.willRelease === false, { status: c.status, msg: c.body?.message, no: cv?.moNumber, qty: cv?.totalPlannedQty, status2: cv?.status })
    check('nothing is kept: no order, no line, no number', (await moState()) === before, { before, after: await moState() })
    const released = await call('POST', '/production/orders/preview', createBody(true))
    check('…and release is reflected too, still nothing kept', released.status === 200 && released.body?.data?.willRelease === true && (await moState()) === before, { status: released.status, willRelease: released.body?.data?.willRelease })
    const noLines = await call('POST', '/production/orders/preview', { ...createBody(), lines: [] })
    check('an order the save would refuse (no lines) is refused, and keeps nothing', noLines.status >= 400 && noLines.status < 500 && !!noLines.body?.message && (await moState()) === before, { status: noLines.status, msg: noLines.body?.message })
    const lostId = `zz-mol-${Date.now()}`
    await prisma.stockRequest.create({ data: { id: lostId, kind: 'MO_CREATE', result: {} } })
    try {
      const again = await call('POST', '/production/orders/preview', { ...createBody(), requestId: lostId })
      check('a create pressed again after it went through is told it was saved (ALREADY_SAVED)', again.status === 409 && again.body?.code === 'ALREADY_SAVED', { status: again.status, body: JSON.stringify(again.body).slice(0, 160) })
    } finally {
      await prisma.stockRequest.delete({ where: { id: lostId } })
    }

    // A real draft, to preview editing it; closed and deleted after.
    const made = (await call('POST', '/production/orders', createBody())).body?.data
    try {
      if (!made?.id) throw new Error('could not make the test order')
      const editState = await moState()
      const e = await call('POST', `/production/orders/${made.id}/preview`, { ...createBody(), lines: [{ styleId: style.id, color: 'Sky Blue', sizes: [{ sizeId: style.sizes[0], qty: 40 }, { sizeId: style.sizes[1], qty: 20 }] }] })
      const ev = e.body?.data
      check('editing a draft previews the summary under its own number, with what changed', e.status === 200 && ev?.mo?.moNumber === made.moNumber && ev?.mo?.totalPlannedQty === 60 && Array.isArray(ev?.changes) && ev.changes.length > 0, { status: e.status, msg: e.body?.message, no: ev?.mo?.moNumber, qty: ev?.mo?.totalPlannedQty, changes: ev?.changes })
      check('nothing is kept: no line changed, no order touched', (await moState()) === editState, { before: editState, after: await moState() })
      const er = await call('POST', `/production/orders/${made.id}/preview`, { ...createBody(), release: true })
      check('…and release on an edit is reflected too', er.status === 200 && er.body?.data?.willRelease === true, { status: er.status, willRelease: er.body?.data?.willRelease })
    } finally {
      if (made?.id) {
        await call('POST', `/production/orders/${made.id}/close`, { reason: 'ZZTEST dry run' })
        await call('DELETE', `/production/orders/${made.id}?mode=permanent`)
      }
    }
  }

  console.log(`\n${pass} passed, ${fail} failed`)
}

main()
  .catch((e) => {
    console.error(e)
    fail++
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
