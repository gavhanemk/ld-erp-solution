/**
 * No document saved on a parent item (1 Dec 2026), on the demo database only,
 * through the API, with ZZTEST data. A parent's stock is its variants', so
 * every document that leads to stock is refused on the parent as it is saved,
 * not later at its issue or approval:
 *   - a ZZTEST parent with two variants (two colours, one size);
 *   - requisition, stock-in, count, job-work challan and take-back, customer
 *     receipt (new and edited) and its Excel import, MO extra, sample
 *     materials, purchase enquiry (new and edited), purchase bill (new and
 *     edited): each refused on the parent with a 4xx naming its variants, and
 *     taken on a variant where that is cheap to set up;
 *   - the assistant's requisition passes the parent over and shows colours;
 *   - a plain ZZTEST item on open documents (requisition, stock-in, enquiry,
 *     customer receipt, MO extra, sample) can't be given variants: 409 naming
 *     them; once they are closed, it can.
 *
 * Sampling is switched off on the demo API, so its service is called directly,
 * as its route calls it; the assistant's requisition is described, never
 * confirmed. Not tried here: a job-work challan or a bill on a variant (one
 * needs stock at the store, the other books into the accounts). An earlier
 * run stopped half way has its documents closed at the start.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-variant-guards.ts
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '../packages/database/src/index'
import { zztestJobWorker } from './zztest-job-worker'
import { runWriteTool } from '../apps/api/src/services/ai/writeTools'
import { actOnSample, createSample } from '../apps/api/src/services/sampling.service'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const send = () =>
    fetch(`${API}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  // The demo API reloads when a file is saved: a refused connection is tried again, never a request it answered.
  let r: Response | null = null
  for (let i = 0; !r; i++) {
    try {
      r = await send()
    } catch (e: any) {
      if (i >= 10 || e?.cause?.code !== 'ECONNREFUSED') throw e
      await new Promise((ok) => setTimeout(ok, 3000))
    }
  }
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300
/** Refused as the client's mistake, with a message that names the variants. */
const refusedFor = (r: Res, variantCode: string) => r.status >= 400 && r.status < 500 && String(r.body?.message ?? '').includes(variantCode)

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) {
    console.error('Set E2E_EMAIL and E2E_PASSWORD.')
    process.exitCode = 2
    return
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: not lderp_demo.')
    process.exitCode = 2
    return
  }
  token = (
    await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  ).accessToken
  if (!token) throw new Error('login failed')
  const run = randomUUID().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')
  const note = `ZZTEST variant guards ${run}`

  // Sampling is switched off on the demo API (lib/pilot.ts), so its service is
  // called as the route calls it, in a transaction, as the demo admin.
  const admin = await prisma.user.findFirst({ where: { email }, select: { id: true, email: true, roleId: true, role: { select: { name: true } } } })
  const actor = { id: admin!.id, email: admin!.email, name: 'ZZTEST', roleId: admin!.roleId, role: admin!.role.name, superAdmin: true }
  const T = { timeout: 60000, maxWait: 15000 }
  const asRes = async (work: () => Promise<any>): Promise<Res> => {
    try {
      return { status: 200, body: { data: await work() } }
    } catch (e: any) {
      return { status: e?.statusCode ?? 500, body: { message: e?.message, code: e?.code } }
    }
  }

  // An earlier run stopped half way (the API reloading under it) leaves its documents open:
  // they are closed, refused, cancelled or withdrawn here, never deleted.
  const earlier = 'ZZTEST variant guards '
  const [oldMrs, oldAdjs, oldGrns, oldExtras, oldEnqs, oldSamples] = await Promise.all([
    prisma.materialRequisition.findMany({ where: { notes: { startsWith: earlier }, status: { not: 'REJECTED' }, closedAt: null }, select: { id: true } }),
    prisma.stockAdjustment.findMany({ where: { reason: { contains: earlier }, status: 'PENDING' }, select: { id: true } }),
    prisma.customerGRN.findMany({ where: { notes: { startsWith: earlier }, status: { in: ['DRAFT', 'SUBMITTED'] } }, select: { id: true } }),
    prisma.materialExtra.findMany({ where: { reason: { startsWith: earlier }, status: 'PENDING' }, select: { id: true } }),
    prisma.purchaseEnquiry.findMany({ where: { notes: { startsWith: earlier }, status: { not: 'CLOSED' }, deletedAt: null }, select: { id: true } }),
    prisma.sampleRequest.findMany({ where: { title: { startsWith: earlier }, cancelledAt: null }, select: { id: true, version: true } }),
  ])
  for (const d of oldMrs) await call('POST', `/inventory/requisitions/${d.id}/close`, { reason: note })
  for (const d of oldAdjs) await call('POST', `/inventory/adjustments/${d.id}/reject`, { reason: note })
  for (const d of oldGrns) await call('PATCH', `/inventory/customer-grn/${d.id}/cancel`, { reason: note })
  for (const d of oldExtras) await call('POST', `/production/orders/extras/${d.id}/withdraw`, {})
  for (const d of oldEnqs) await call('PATCH', `/purchase/enquiries/${d.id}/close`, { reason: note })
  for (const d of oldSamples) await asRes(() => prisma.$transaction((tx) => actOnSample(tx as never, d.id, { version: d.version, action: 'CANCEL', data: note }, actor), T))

  // ── A parent with two variants ──
  const master = (await call('GET', '/masters/parameters')).body?.data ?? []
  const colour = master.find((p: any) => p.code === 'COLOUR')
  const size = master.find((p: any) => p.code === 'SIZE')
  const addValue = async (p: any, name: string, code: string) => (await call('POST', `/masters/parameters/${p.id}/values`, { name, code })).body?.data
  const c1 = await addValue(colour, `ZZTEST Plum ${run}`, `VP${run}`)
  const c2 = await addValue(colour, `ZZTEST Sand ${run}`, `VS${run}`)
  const s1 = await addValue(size, `ZZTEST 20L ${run}`, `V20${run}`)
  const cat = await prisma.itemCategory.findFirst({ where: { name: 'Buttons & Fasteners', isActive: true, parentId: { not: null } }, select: { id: true } })
  const uom = await prisma.uOM.findFirst({ where: { symbol: { in: ['pcs', 'PCS', 'Pcs'] } }, select: { id: true } })
  if (!cat || !uom || !c1?.id || !c2?.id || !s1?.id) throw new Error('No Buttons & Fasteners sub-category, pcs unit or parameter values on the demo')
  const made = await call('POST', '/masters/items', {
    name: `ZZTEST Guard Button ${run}`,
    uomId: uom.id,
    categoryId: cat.id,
    standardRate: 2,
    variantValues: { [colour.id]: [c1.id, c2.id], [size.id]: [s1.id] },
  })
  const parent = made.body?.data
  const variants: any[] = parent?.id ? ((await call('GET', `/masters/items/${parent.id}/variants`)).body?.data?.variants ?? []) : []
  check('a ZZTEST parent is made with two variants', made.status === 201 && variants.length === 2, [made.status, made.body?.message, variants.length])
  if (!parent?.id || variants.length !== 2) throw new Error('No parent to test with')
  const [v1, v2] = variants
  const plainRes = await call('POST', '/masters/items', { name: `ZZTEST Guard Plain ${run}`, uomId: uom.id, categoryId: cat.id, standardRate: 2 })
  const plain = plainRes.body?.data
  check('a plain ZZTEST item is made', plainRes.status === 201 && !!plain?.id, plainRes.body?.message)

  // What the documents need.
  const store = await prisma.warehouse.findFirst({ where: { isActive: true, kind: 'GENERAL', purpose: 'GENERAL', departmentId: null, name: { startsWith: 'ZZTEST' } }, select: { id: true, name: true } })
  const dept = await prisma.department.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  const customer = await prisma.customer.findFirst({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
  const supplier = await prisma.supplier.findFirst({ where: { isActive: true, gstin: { not: null }, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' }, select: { id: true } })
  const challan = await prisma.jobWorkChallan.findFirst({
    where: { status: { in: ['SENT', 'PARTLY_BACK'] }, cancelledAt: null, jobWorker: { isActive: true }, toWarehouse: { isActive: true } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, challanNumber: true, jobWorkerId: true, toWarehouseId: true, lines: { select: { id: true }, take: 1 } },
  })
  const mo = await prisma.manufacturingOrder.findFirst({
    where: { status: { in: ['RELEASED', 'CUTTING', 'STITCHING'] }, lines: { some: { style: { code: { startsWith: 'ZZTEST' } } } } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, moNumber: true },
  })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' }, select: { id: true } })
  const bill = await prisma.purchaseInvoice.findFirst({ where: { status: { not: 'CANCELLED' }, paidAmount: 0, supplierInvoiceNo: { startsWith: 'ZZB-' } }, orderBy: { createdAt: 'desc' }, select: { id: true } })
  if (!store || !dept || !customer || !supplier) throw new Error('The demo has no ZZTEST store, department, customer or supplier')

  // ── Requisition ──
  const mrParent = await call('POST', '/inventory/requisitions', { departmentId: dept.id, warehouseId: store.id, notes: note, lines: [{ itemId: parent.id, requestedQty: 5 }] })
  check('a requisition on the parent is refused, naming its variants', refusedFor(mrParent, v1.code) && mrParent.body?.code === 'PICK_A_VARIANT', [mrParent.status, mrParent.body?.message])
  const mrVariant = await call('POST', '/inventory/requisitions', { departmentId: dept.id, warehouseId: store.id, notes: note, lines: [{ itemId: v1.id, requestedQty: 5 }] })
  check('…and taken on a variant', mrVariant.status === 201, mrVariant.body?.message)

  // ── Stock-in and count ──
  const inParent = await call('POST', '/inventory/stock-in', { warehouseId: store.id, source: 'OTHER', notes: note, lines: [{ itemId: parent.id, qty: 5, unitRate: 2 }] })
  check('a stock-in on the parent is refused as it is saved, not at approval', refusedFor(inParent, v1.code) && !inParent.body?.data, [inParent.status, inParent.body?.message])
  const inVariant = await call('POST', '/inventory/stock-in', { warehouseId: store.id, source: 'OTHER', notes: note, lines: [{ itemId: v1.id, qty: 5, unitRate: 2 }] })
  check('…and taken on a variant', inVariant.status === 201, inVariant.body?.message)
  const countParent = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: note, lines: [{ itemId: parent.id, countedQty: 0 }] })
  check('a count on the parent is refused', refusedFor(countParent, v1.code), [countParent.status, countParent.body?.message])
  const countVariant = await call('POST', '/inventory/adjustments', { warehouseId: store.id, reason: note, lines: [{ itemId: v2.id, countedQty: 0 }] })
  check('…and taken on a variant', countVariant.status === 201, countVariant.body?.message)

  // ── Job work ──
  // A challan goes on an order (a Quick order here) to the job worker's own store (Job Work Out Phase 2).
  const unit = await zztestJobWorker(call)
  const jwParent = await call('POST', '/inventory/job-work', {
    jobWorkerId: unit.jobWorkerId,
    operationId: unit.operationId,
    fromWarehouseId: store.id,
    toWarehouseId: unit.storeId,
    notes: note,
    lines: [{ itemId: parent.id, qty: 1 }],
  })
  check('a job-work challan on the parent is refused', refusedFor(jwParent, v1.code) && jwParent.body?.code === 'PICK_A_VARIANT', [jwParent.status, jwParent.body?.code, jwParent.body?.message])
  if (challan) {
    const backParent = await call('POST', `/inventory/job-work/${challan.id}/returns`, {
      notes: note,
      lines: [{ challanLineId: challan.lines[0].id, consumedQty: 1, itemId: parent.id, receivedQty: 1, warehouseId: store.id }],
    })
    check(`a take-back on ${challan.challanNumber} bringing the parent back is refused`, refusedFor(backParent, v1.code), [backParent.status, backParent.body?.message])
  } else check('a sent job-work challan to take back against', false, 'none on the demo')

  // ── Customer receipt ──
  const grnBody = (itemId: string) => ({ customerId: customer.id, warehouseId: store.id, action: 'DRAFT', notes: note, lines: [{ itemId, challanQty: 2, receivedQty: 2 }] })
  const grnParent = await call('POST', '/inventory/customer-grn', grnBody(parent.id))
  check("a customer's receipt on the parent is refused", refusedFor(grnParent, v1.code), [grnParent.status, grnParent.body?.message])
  const grnVariant = await call('POST', '/inventory/customer-grn', grnBody(v1.id))
  const grn = grnVariant.body?.data
  check('…and kept as a draft on a variant', grnVariant.status === 201 && grn?.status === 'DRAFT', grnVariant.body?.message)
  const grnEdit = grn?.id ? await call('PATCH', `/inventory/customer-grn/${grn.id}`, grnBody(parent.id)) : null
  check('…and a draft edited onto the parent is refused', !!grnEdit && refusedFor(grnEdit, v1.code), [grnEdit?.status, grnEdit?.body?.message])

  // ── Customer receipt from a sheet ──
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`
  const csv = [
    ['Customer', 'Store', 'Their Challan No', 'Item Code', 'Item Name', 'Arrived Qty'],
    [customer.name, store.name, `ZZ${run}-1`, parent.code, '', '3'],
    [customer.name, store.name, `ZZ${run}-2`, '', parent.name, '3'],
    [customer.name, store.name, `ZZ${run}-3`, v2.code, '', '3'],
  ]
    .map((r) => r.map(q).join(','))
    .join('\n')
  const preview = await call('POST', '/inventory/customer-grn/import', { fileName: `zztest-${run}.csv`, file: Buffer.from(csv).toString('base64') })
  const rows: any[] = preview.body?.data?.rows ?? []
  const said = (row: number) => (rows.find((r) => r.row === row)?.problems ?? []).join(' | ')
  check("the sheet's row with the parent's code is an error naming its variants", /colours and sizes/.test(said(2)) && said(2).includes(v1.code) && said(2).includes(v2.code), said(2))
  check("…a row with only the parent's name asks which variant, never takes the parent", said(3).includes(v1.code) && said(3).includes(v2.code) && !said(3).includes(`${parent.code} `), said(3))
  check('…and a row with a variant is fine', okay(preview) && said(4) === '', [preview.status, preview.body?.message, said(4)])

  // ── MO extra ──
  let extraVariant: any = null
  if (mo) {
    const exParent = await call('POST', `/production/orders/${mo.id}/extras`, { itemId: parent.id, qty: 1, reason: note })
    check(`extra material on ${mo.moNumber} for the parent is refused`, refusedFor(exParent, v1.code), [exParent.status, exParent.body?.message])
    const exVariant = await call('POST', `/production/orders/${mo.id}/extras`, { itemId: v1.id, qty: 1, reason: note })
    extraVariant = exVariant.body?.data
    check('…and asked for on a variant', exVariant.status === 201, exVariant.body?.message)
  } else check('an open ZZTEST MO to ask extra material on', false, 'none on the demo')

  // ── Sample materials (through the service: see above) ──
  let sample: any = null
  const sampleAction = async (action: string, data: unknown) => {
    const cmd = { version: sample.version, roundId: sample.rounds[0].id, action, data } as Parameters<typeof actOnSample>[2]
    const r = await asRes(() => prisma.$transaction((tx) => actOnSample(tx as never, sample.id, cmd, actor), T))
    if (okay(r)) sample = r.body.data
    return r
  }
  const bomLine = (itemId: string) => ({ component: 'Body', itemId, qtyPerPiece: 1 })
  if (brand) {
    const created = await asRes(() =>
      prisma.$transaction((tx) => createSample(tx as never, { clientKey: randomUUID(), title: note, customerId: null, brandId: brand.id, buyerRef: '', owner: 'ZZTEST', brief: note, requiredAt: null }, actor), T),
    )
    sample = created.body?.data
    check('a ZZTEST sample request is made', okay(created) && !!sample?.rounds?.[0]?.id, created.body?.message)
  }
  if (sample?.rounds?.[0]?.id) {
    const smParent = await sampleAction('SAVE_DRAFT', { materials: [bomLine(parent.id)] })
    check("a sample's material on the parent is refused", refusedFor(smParent, v1.code) && smParent.body?.code === 'PICK_A_VARIANT', [smParent.status, smParent.body?.message])
    const smVariant = await sampleAction('SAVE_DRAFT', { materials: [bomLine(v1.id)] })
    check('…and taken on a variant', okay(smVariant), smVariant.body?.message)
  }

  // ── Purchase enquiry ──
  const enqParent = await call('POST', '/purchase/enquiries', { notes: note, lines: [{ itemId: parent.id, qty: 4 }] })
  check('a purchase enquiry on the parent is refused', refusedFor(enqParent, v1.code), [enqParent.status, enqParent.body?.message])
  const enqVariant = await call('POST', '/purchase/enquiries', { notes: note, lines: [{ itemId: v1.id, qty: 4 }] })
  const enquiry = enqVariant.body?.data
  check('…and raised on a variant', enqVariant.status === 201 && !!enquiry?.id, enqVariant.body?.message)
  const enqEdit = enquiry?.id ? await call('PATCH', `/purchase/enquiries/${enquiry.id}`, { lines: [{ itemId: parent.id, qty: 4 }] }) : null
  check('…and an enquiry edited onto the parent is refused', !!enqEdit && refusedFor(enqEdit, v1.code), [enqEdit?.status, enqEdit?.body?.message])

  // ── Purchase bill ──
  const today = new Date().toISOString().slice(0, 10)
  const billParent = await call('POST', '/purchase/bills', {
    supplierId: supplier.id,
    supplierInvoiceNo: `ZZTEST-VG-${run}`,
    supplierInvoiceDate: today,
    notes: note,
    lines: [{ itemId: parent.id, qty: 1, unitPrice: 2, gstRate: 5 }],
  })
  check('a purchase bill on the parent is refused', refusedFor(billParent, v1.code), [billParent.status, billParent.body?.message])
  if (bill) {
    const billEdit = await call('PATCH', `/purchase/bills/${bill.id}`, { lines: [{ itemId: parent.id, qty: 1, unitPrice: 2, gstRate: 5 }] })
    const untouched = await prisma.purchaseInvoiceLine.count({ where: { billId: bill.id, itemId: parent.id } })
    check('…and a line on the parent added to a bill is refused, the bill untouched', refusedFor(billEdit, v1.code) && untouched === 0, [billEdit.status, billEdit.body?.message])
  } else check('an unpaid ZZTEST bill to edit', false, 'none on the demo')

  // ── The assistant's requisition: described only, never confirmed, so nothing is saved ──
  // The card's confirm code is signed; this process signs its own, never checked by the API.
  process.env.JWT_SECRET ||= `zztest-local-${randomUUID()}`
  const ctx = { userId: admin!.id, userName: 'ZZTEST', ip: null, turnCount: 1, can: () => true }
  const ask = (items: string) => runWriteTool('create_requisition', { department: dept.name, warehouse: store.name, items, purpose: note }, ctx) as Promise<any>
  const byName = await ask(`${parent.name} x 2`)
  check(
    "the assistant passes the parent over and asks which colour, showing each one's",
    String(byName?.error ?? '').includes(v1.code) && String(byName?.error ?? '').includes(c1.name) && !String(byName?.error ?? '').includes(`(${parent.code})`),
    byName,
  )
  const byCode = await ask(`${v2.code} x 2`)
  check("…a variant's code is taken, its colour shown on the card", String(byCode?.wouldDo ?? '').includes(c2.name) && !byCode?.error, byCode)

  // ── A plain item on open documents can't become a parent ──
  const open: Record<string, string | undefined> = {}
  const mrPlain = await call('POST', '/inventory/requisitions', { departmentId: dept.id, warehouseId: store.id, notes: note, lines: [{ itemId: plain.id, requestedQty: 5 }] })
  open.mr = mrPlain.body?.data?.mrNumber
  const inPlain = await call('POST', '/inventory/stock-in', { warehouseId: store.id, source: 'OTHER', notes: note, lines: [{ itemId: plain.id, qty: 5, unitRate: 2 }] })
  open.adj = inPlain.body?.data?.adjustmentNumber
  const enqPlain = enquiry?.id ? await call('PATCH', `/purchase/enquiries/${enquiry.id}`, { lines: [{ itemId: plain.id, qty: 4 }] }) : null
  open.enq = enqPlain && okay(enqPlain) ? enquiry.enquiryNumber : undefined
  const grnPlain = grn?.id ? await call('PATCH', `/inventory/customer-grn/${grn.id}`, grnBody(plain.id)) : null
  open.grn = grnPlain && okay(grnPlain) ? grn.grnNumber : undefined
  const exPlain = mo ? await call('POST', `/production/orders/${mo.id}/extras`, { itemId: plain.id, qty: 1, reason: note }) : null
  open.extra = exPlain?.body?.data?.number
  const smPlain = sample?.rounds?.[0]?.id ? await sampleAction('SAVE_DRAFT', { materials: [bomLine(plain.id)] }) : null
  open.sample = smPlain && okay(smPlain) ? sample.number : undefined
  check('the plain item is put on six open documents', Object.values(open).filter(Boolean).length === 6, open)
  const ticks = { values: { [colour.id]: [c1.id], [size.id]: [s1.id] } }
  const refused = await call('POST', `/masters/items/${plain.id}/variants`, ticks)
  const msg = String(refused.body?.message ?? '')
  const missing = Object.entries(open).filter(([, n]) => n && !msg.includes(n))
  check('…so it is refused variants: 409 naming each of them', refused.status === 409 && refused.body?.code === 'PARENT_ON_OPEN_DOCUMENTS' && missing.length === 0, [refused.status, msg, missing])
  const none = await prisma.item.count({ where: { parentItemId: plain.id } })
  check('…and no variant was made', none === 0, none)

  // Each closed, rejected, cancelled or withdrawn: nothing open is left on it.
  const closed = [
    mrPlain.body?.data?.id && (await call('POST', `/inventory/requisitions/${mrPlain.body.data.id}/close`, { reason: note })),
    inPlain.body?.data?.id && (await call('POST', `/inventory/adjustments/${inPlain.body.data.id}/reject`, { reason: note })),
    enquiry?.id && (await call('PATCH', `/purchase/enquiries/${enquiry.id}/close`, { reason: note })),
    grn?.id && (await call('PATCH', `/inventory/customer-grn/${grn.id}/cancel`, { reason: note })),
    exPlain?.body?.data?.id && (await call('POST', `/production/orders/extras/${exPlain.body.data.id}/withdraw`, {})),
    sample?.id && (await sampleAction('CANCEL', note)),
  ].filter(Boolean) as Res[]
  check('…they are closed, rejected, cancelled or withdrawn', closed.length === 6 && closed.every(okay), closed.map((r) => [r.status, r.body?.message]))
  const after = await call('POST', `/masters/items/${plain.id}/variants`, ticks)
  check('…after which its variants are made', after.status === 201 && after.body?.data?.made?.length === 1, [after.status, after.body?.message])

  // ── Tidy: the rest closed too, then the items and values switched off, as check-item-variants leaves its own ──
  if (mrVariant.body?.data?.id) await call('POST', `/inventory/requisitions/${mrVariant.body.data.id}/close`, { reason: note })
  if (inVariant.body?.data?.id) await call('POST', `/inventory/adjustments/${inVariant.body.data.id}/reject`, { reason: note })
  if (extraVariant?.id) await call('POST', `/production/orders/extras/${extraVariant.id}/withdraw`, {})
  const madeLater: any[] = after.body?.data?.variants ?? []
  for (const id of [parent.id, plain.id, ...variants.map((v) => v.id), ...madeLater.map((v) => v.id)]) await call('PATCH', `/masters/items/${id}`, { isActive: false })
  for (const v of [c1, c2, s1]) await call('PATCH', `/masters/parameter-values/${v.id}`, { isActive: false })

  console.log(`\n${pass} passed, ${fail} failed — ZZTEST data stays on the demo, closed and switched off (run ${run})`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
