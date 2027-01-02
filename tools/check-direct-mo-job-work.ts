/**
 * A manufacturing order made directly, with no sales order — material issued to
 * it, ours or (on a job-work MO) the customer's — against a running API and
 * the demo database (lderp_demo) only. Refuses any other database. Uses ZZTEST
 * customers, LD's demo shirt style LD-SH-2601 and ZZTEST fabric; never VHAGAR's.
 * From apps/api:
 *
 *   DATABASE_URL="postgresql://postgres:demo@localhost:5433/lderp_demo?schema=ld_erp" \
 *   E2E_EMAIL=... E2E_PASSWORD=... E2E_API=http://localhost:5114/api npx tsx ../../tools/check-direct-mo-job-work.ts
 *
 * The rules (11 Dec 2026):
 *   - ours on a direct MO: asked for, approved, issued (as before);
 *   - an MO says whether it is job work: copied from its sales order, or on a
 *     direct MO for a customer, as picked; never on one for stock or samples;
 *   - a customer's material goes only to a released job-work MO of that customer
 *     (WRONG_OWNER, NOT_JOB_WORK, MO_NOT_LIVE), with or without a sales order;
 *   - what a job-work MO makes is the customer's: finished goods in at ₹0 as
 *     theirs, garment tags theirs; their fabric is cut there; extra material
 *     and the material plan name them;
 *   - a direct MO joins a sales order only when both are job work or neither,
 *     for the same customer; edited, it stays job work while their material is
 *     asked for on it.
 */
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5114/api').replace(/\/+$/, '')
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 600)}` : ''}`)
}
type Res = { status: number; body: any }
const okay = (r: Res) => r.status >= 200 && r.status < 300
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  let j: any = null
  try { j = await r.json() } catch {}
  return { status: r.status, body: j }
}

async function customer(name: string) {
  const found = (await call('GET', `/masters/customers?limit=5&active=true&q=${encodeURIComponent(name)}`)).body?.data ?? []
  const c = found.find((x: any) => x.name === name)
  if (c) return c as { id: string; name: string }
  const made = await call('POST', '/masters/customers', { name, type: 'JOB_WORK', billingStateCode: '27' })
  if (!okay(made)) throw new Error(`Could not make ${name}: ${made.status} ${made.body?.message}`)
  return made.body.data as { id: string; name: string }
}

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) { console.error('Set E2E_EMAIL and E2E_PASSWORD.'); process.exitCode = 2; return }
  const [{ current_database: dbName }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`
  if (dbName !== 'lderp_demo') { console.error('Refusing to run: not lderp_demo.'); process.exitCode = 2; return }
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  token = login.accessToken ?? login.data?.accessToken
  if (!token) throw new Error('login failed')
  const stamp = Date.now().toString().slice(-6)

  // ── Setup: customers, style, stores, our fabric, their fabric ──
  const C = await customer('ZZTEST JW Customer')
  const D = await customer('ZZTEST JW Other Customer')
  const style = ((await call('GET', '/production/direct/styles')).body?.data ?? []).find((s: any) => s.code === 'LD-SH-2601')
  if (!style || /vhagar/i.test(style.brand?.name ?? '')) throw new Error('The demo style LD-SH-2601 (not VHAGAR) is needed')
  const detail = (await call('GET', `/production/direct/styles/${style.id}`)).body?.data
  const [S1, S2] = detail?.sizes ?? []
  const colour = (detail?.colours ?? []).find((c: any) => c.item?.id)
  if (!S1 || !S2 || !colour) throw new Error('LD-SH-2601 needs two sizes and a colour with its finished item')
  const sizes = [{ sizeId: S1.id, qty: 3 }, { sizeId: S2.id, qty: 2 }]
  const fabricStore = await prisma.warehouse.findFirstOrThrow({ where: { name: 'Fabric Warehouse', isActive: true }, select: { id: true } })
  const fgStore = await prisma.warehouse.findFirstOrThrow({ where: { kind: 'FINISHED_GOODS', isActive: true, purpose: 'GENERAL' }, select: { id: true } })
  const dept = (await call('GET', '/masters/departments?limit=1&active=true')).body?.data?.[0]
  if (!dept) throw new Error('A department is needed')

  const directMo = (over: Record<string, unknown>) =>
    call('POST', '/production/orders', { brandId: style.brandId, notes: 'ZZTEST direct MO', lines: [{ styleId: style.id, color: colour.color, sizes }], ...over })
  // An MO issues what its plan calls for: the shirt's fabric (in metres), ours or the customer's.
  const stockMo = await directMo({ purpose: 'STOCK', release: true })
  const planRows: any[] = (await call('GET', `/production/orders/${stockMo.body?.data?.id}/materials`)).body?.data?.rows ?? []
  const fabric = planRows.find((r) => r.item?.uom === 'mtr' && !r.extraOnly)?.item as { id: string; name: string } | undefined
  if (!fabric) throw new Error("The shirt's BOM names no fabric in metres")
  const ours = fabric
  const theirs = fabric

  // Our fabric in the store: counted up by an approved adjustment when short.
  const onHand = async (itemId: string, ownership: 'OWNED' | 'CUSTOMER_OWNED', ownerCustomerId: string | null) => {
    const { _sum } = await prisma.stockLedger.aggregate({
      where: { itemId, warehouseId: fabricStore.id, ownership, ownerCustomerId, grade: 'A', sizeId: null, brandId: null },
      _sum: { inQty: true, outQty: true },
    })
    return Number(_sum.inQty ?? 0) - Number(_sum.outQty ?? 0)
  }
  // Every run stands on its own: the same checks, whatever earlier runs left.
  // Ours: counted up by an approved adjustment only when short — one check either way.
  const ownBefore = await onHand(ours.id, 'OWNED', null)
  if (ownBefore < 10) {
    const count = await call('POST', '/inventory/adjustments', { warehouseId: fabricStore.id, reason: 'ZZTEST stock for the direct MO checks', lines: [{ itemId: ours.id, countedQty: ownBefore + 50, unitRate: 100 }] })
    if (count.body?.data?.id) await call('POST', `/inventory/adjustments/${count.body.data.id}/approve`, {})
  }
  const ownNow = await onHand(ours.id, 'OWNED', null)
  check(`our ${ours.name} is in the store for the issues below (${ownNow} on hand)`, ownNow >= 10, { ownBefore, ownNow })
  // Theirs: this run's own receipt from C, the way the screen does it — packed, QC'd,
  // approved — so the issue below never leans on an earlier run's stock.
  const roll = (await prisma.uOM.findFirst({ where: { name: { startsWith: 'Roll' } }, select: { id: true } })) ?? (await prisma.uOM.findFirstOrThrow({ select: { id: true } }))
  const theirsBefore = await onHand(theirs.id, 'CUSTOMER_OWNED', C.id)
  const grn = await call('POST', '/inventory/customer-grn', {
    customerId: C.id,
    warehouseId: fabricStore.id,
    challanNumber: `ZZ-DMO-${stamp}`,
    action: 'SUBMIT',
    lines: [{ itemId: theirs.id, challanQty: 4, receivedQty: 4, packUomId: roll.id, rolls: [{ meters: 2 }, { meters: 2 }] }],
  })
  const qc = grn.body?.data?.id
    ? await call('POST', `/inventory/customer-grn/${grn.body.data.id}/inspect`, { lines: grn.body.data.lines.map((l: any) => ({ lineId: l.id, rejectedQty: 0 })), inspectionNotes: 'ZZTEST', approve: true })
    : grn
  const theirsNow = await onHand(theirs.id, 'CUSTOMER_OWNED', C.id)
  check(`4 of ${C.name}'s fabric received into stock this run (customer material in)`, okay(qc) && qc.body?.data?.status === 'POSTED' && theirsNow === theirsBefore + 4, [qc.status, qc.body?.message, theirsBefore, theirsNow])

  const requisition = (moId: string, itemId: string, owner: string | null) =>
    call('POST', '/inventory/requisitions', {
      departmentId: dept.id,
      warehouseId: fabricStore.id,
      moId,
      notes: 'ZZTEST direct MO',
      lines: [{ itemId, requestedQty: 2, purpose: 'ZZTEST', ...(owner ? { ownership: 'CUSTOMER_OWNED', ownerCustomerId: owner } : {}) }],
    })
  const approveAndIssue = async (mrId: string) => {
    const ap = await call('PATCH', `/inventory/requisitions/${mrId}/approve`, {})
    const mr = await prisma.materialRequisition.findUniqueOrThrow({ where: { id: mrId }, select: { lines: { select: { id: true, itemId: true, ownership: true, ownerCustomerId: true } } } })
    let is = await call('POST', `/inventory/requisitions/${mrId}/issue`, { lines: mr.lines.map((l) => ({ lineId: l.id, issueQty: 2 })) })
    // Stickered fabric is issued by its sticker, never a typed quantity (sticker issuing, #206): the oldest, 2 in all.
    if (is.status === 400 && is.body?.code === 'SCAN_TO_ISSUE') {
      for (const l of mr.lines) {
        let left = 2
        // Central stickers first: the issue draws them into the order's brand (older demo stickers name a brand that holds none).
        const pkgs = await prisma.stockPackage.findMany({
          where: { itemId: l.itemId, warehouseId: fabricStore.id, ownership: l.ownership, ownerCustomerId: l.ownerCustomerId, status: 'IN_STOCK', grade: { notIn: ['R', 'Q'] }, qty: { gt: 0 } },
          orderBy: [{ brandId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }, { code: 'asc' }],
          select: { id: true, qty: true },
        })
        for (const p of pkgs) {
          if (left <= 0.0005) break
          const qty = Math.min(left, Number(p.qty))
          is = await call('POST', `/packages/${p.id}/issue`, { mrId, lineId: l.id, qty, fifoReason: 'ZZTEST: central stock, for the order’s brand', requestId: `zz-dmo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` })
          if (!okay(is)) break
          left = Math.round((left - qty) * 1000) / 1000
        }
      }
    }
    return { ap, is }
  }
  const issuedOut = (mrId: string) => prisma.stockLedger.findMany({ where: { referenceId: mrId, outQty: { gt: 0 } }, select: { itemId: true, ownership: true, ownerCustomerId: true, outQty: true } })

  // ── 1. Ours on a direct MO ──
  console.log('\nOur own material on a direct MO')
  check('a direct MO for stock is made and released; it is not job work', stockMo.status === 201 && stockMo.body?.data?.status === 'RELEASED' && stockMo.body?.data?.isJobWork === false, [stockMo.status, stockMo.body?.message])
  const ownMr = await requisition(stockMo.body?.data?.id, ours.id, null)
  check('our fabric is asked for on it', ownMr.status === 201, [ownMr.status, ownMr.body?.message])
  if (ownMr.body?.data?.id) {
    const { ap, is } = await approveAndIssue(ownMr.body.data.id)
    const out = await issuedOut(ownMr.body.data.id)
    check('…approved and issued: 2 of ours leave the store for it', okay(ap) && okay(is) && out.length === 1 && out[0].ownership === 'OWNED' && Number(out[0].outQty) === 2, [ap.status, is.status, is.body?.message, out])
  }

  // ── 2. Requisitions want a released MO ──
  console.log('\nA requisition wants a released MO')
  const draftMo = await directMo({ purpose: 'STOCK' })
  const onDraft = await requisition(draftMo.body?.data?.id, ours.id, null)
  check('a draft direct MO: refused', onDraft.status === 400 && onDraft.body?.code === 'MO_NOT_LIVE', [onDraft.status, onDraft.body?.code, onDraft.body?.message])

  // ── 3. Which MO can be job work ──
  console.log('\nWhich MO is job work')
  const stockJw = await directMo({ purpose: 'STOCK', isJobWork: true })
  check('a direct MO for stock cannot be job work', stockJw.status === 400, [stockJw.status, stockJw.body?.message])
  const sampleJw = await directMo({ purpose: 'SAMPLE', isJobWork: true })
  check('…nor one for samples', sampleJw.status === 400, [sampleJw.status, sampleJw.body?.message])
  const jw = await directMo({ purpose: 'CUSTOMER', customerId: C.id, isJobWork: true, release: true })
  const jwId: string = jw.body?.data?.id
  check(`a direct MO for ${C.name}, from their material, is job work`, jw.status === 201 && jw.body?.data?.isJobWork === true && jw.body?.data?.customer?.id === C.id, [jw.status, jw.body?.message])
  const noSource = await directMo({ purpose: 'CUSTOMER', customerId: C.id, release: true })
  check(`a direct MO for ${C.name}, whose material not picked: refused`, noSource.status === 400 && noSource.body?.code === 'NO_MATERIAL_SOURCE', [noSource.status, noSource.body?.message])
  const notJw = await directMo({ purpose: 'CUSTOMER', customerId: C.id, materialSource: 'OURS', release: true })
  check(`a direct MO for ${C.name} from our material is not`, notJw.status === 201 && notJw.body?.data?.isJobWork === false, [notJw.status, notJw.body?.data?.isJobWork])

  // ── 4. A customer's material, by MO ──
  console.log("\nA customer's material on a direct MO")
  const theirMr = await requisition(jwId, theirs.id, C.id)
  check(`${C.name}'s fabric is asked for on their job-work MO`, theirMr.status === 201 && theirMr.body?.data?.soId == null, [theirMr.status, theirMr.body?.message])
  if (theirMr.body?.data?.id) {
    const { ap, is } = await approveAndIssue(theirMr.body.data.id)
    const out = await issuedOut(theirMr.body.data.id)
    check(`…approved and issued: 2 of ${C.name}'s leave the store, still theirs`, okay(ap) && okay(is) && out.length === 1 && out[0].ownership === 'CUSTOMER_OWNED' && out[0].ownerCustomerId === C.id, [ap.status, is.status, is.body?.message, out])
  }
  const otherOwner = await requisition(jwId, theirs.id, D.id)
  check(`${D.name}'s material on ${C.name}'s MO: refused`, otherOwner.status === 400 && otherOwner.body?.code === 'WRONG_OWNER', [otherOwner.status, otherOwner.body?.code])
  const onNotJw = await requisition(notJw.body?.data?.id, theirs.id, C.id)
  check(`${C.name}'s material on their MO that is not job work: refused`, onNotJw.status === 400 && onNotJw.body?.code === 'NOT_JOB_WORK', [onNotJw.status, onNotJw.body?.code])
  const onStock = await requisition(stockMo.body?.data?.id, theirs.id, C.id)
  check("a customer's material on a direct MO for stock: refused", onStock.status === 400 && onStock.body?.code === 'WRONG_OWNER', [onStock.status, onStock.body?.code])
  const jwDraft = await directMo({ purpose: 'CUSTOMER', customerId: C.id, isJobWork: true })
  const onJwDraft = await requisition(jwDraft.body?.data?.id, theirs.id, C.id)
  check('…or on a job-work MO still a draft: refused', onJwDraft.status === 400 && onJwDraft.body?.code === 'MO_NOT_LIVE', [onJwDraft.status, onJwDraft.body?.code])

  // ── 5. Through a sales order, as before ──
  console.log('\nThrough a sales order, as before')
  const so = async (customerId: string, isJobWork: boolean) => {
    const r = await call('POST', '/sales/orders', {
      customerId,
      isJobWork,
      confirm: true,
      customerPORef: `ZZ-DMO-${stamp}-${Math.random().toString(36).slice(2, 6)}`,
      lines: [{ itemId: colour.item.id, color: colour.color, totalQty: 5, unitPrice: 45, sizes }],
    })
    if (!okay(r)) throw new Error(`Could not make a sales order: ${r.status} ${r.body?.message}`)
    return r.body.data as { id: string; soNumber: string; lines: Array<{ id: string }> }
  }
  const jwSo = await so(C.id, true)
  const soMo = await call('POST', '/production/orders', { soId: jwSo.id, release: true, lines: [{ soLineId: jwSo.lines[0].id, sizes }] })
  check('an MO raised from a job-work sales order is job work (copied from it)', soMo.status === 201 && soMo.body?.data?.isJobWork === true, [soMo.status, soMo.body?.message])
  const soMr = await requisition(soMo.body?.data?.id, theirs.id, C.id)
  check(`…and ${C.name}'s fabric is asked for on it, against the sales order`, soMr.status === 201 && soMr.body?.data?.soId === jwSo.id, [soMr.status, soMr.body?.message])
  const ownSo = await so(C.id, false)
  const ownSoMo = await call('POST', '/production/orders', { soId: ownSo.id, release: true, lines: [{ soLineId: ownSo.lines[0].id, sizes }] })
  check('an MO raised from an own sales order is not job work', ownSoMo.status === 201 && ownSoMo.body?.data?.isJobWork === false, [ownSoMo.status, ownSoMo.body?.data?.isJobWork])

  // ── 6. Edited ──
  console.log('\nA direct MO edited')
  const jw2 = await directMo({ purpose: 'CUSTOMER', customerId: C.id, isJobWork: true, release: true })
  const asked = await requisition(jw2.body?.data?.id, theirs.id, C.id)
  const body = { brandId: style.brandId, purpose: 'CUSTOMER', customerId: C.id, lines: [{ styleId: style.id, color: colour.color, sizes }] }
  const offJw = await call('PATCH', `/production/orders/${jw2.body?.data?.id}`, { ...body, isJobWork: false })
  check(`while ${C.name}'s material is asked for on it, it stays their job work`, okay(asked) && offJw.status === 409 && offJw.body?.code === 'CUSTOMER_MATERIAL_ASKED', [asked.status, offJw.status, offJw.body?.code])
  const toD = await call('PATCH', `/production/orders/${jw2.body?.data?.id}`, { ...body, customerId: D.id, isJobWork: true })
  check('…and stays theirs', toD.status === 409 && toD.body?.code === 'CUSTOMER_MATERIAL_ASKED', [toD.status, toD.body?.code])
  const stockFlag = await call('PATCH', `/production/orders/${draftMo.body?.data?.id}`, { brandId: style.brandId, purpose: 'STOCK', isJobWork: true, lines: body.lines })
  check('a direct MO for stock is not made job work by an edit', stockFlag.status === 400 && stockFlag.body?.code === 'JOB_WORK_NEEDS_CUSTOMER', [stockFlag.status, stockFlag.body?.code])

  // ── 7. Linked to a sales order later ──
  console.log('\nA direct MO linked to a sales order later')
  const link = (moId: string, soId: string) => call('POST', `/production/orders/${moId}/link`, { soId })
  const jw3 = await directMo({ purpose: 'CUSTOMER', customerId: C.id, isJobWork: true, release: true })
  const linkable = await call('GET', `/production/orders/${jw3.body?.data?.id}/linkable`)
  const offered = (linkable.body?.data ?? []).map((o: any) => o.id)
  check("the orders it can join: that customer's job-work orders only", offered.includes(jwSo.id) && !offered.includes(ownSo.id), [offered.length, offered.includes(jwSo.id), offered.includes(ownSo.id)])
  const toOwn = await link(jw3.body?.data?.id, ownSo.id)
  check("a job-work MO cannot join that customer's own (not job-work) order", toOwn.status === 400 && toOwn.body?.code === 'JOB_WORK', [toOwn.status, toOwn.body?.code])
  const dSo = await so(D.id, true)
  const toOther = await link(jw3.body?.data?.id, dSo.id)
  check("…nor another customer's job-work order", toOther.status === 400 && toOther.body?.code === 'OTHER_CUSTOMER', [toOther.status, toOther.body?.code])
  const stockToJw = await link(draftMo.body?.data?.id, jwSo.id)
  check('a direct MO from our material cannot join a job-work order', stockToJw.status === 400 && stockToJw.body?.code === 'JOB_WORK', [stockToJw.status, stockToJw.body?.code])
  const linked = await link(jw3.body?.data?.id, jwSo.id)
  const after = await prisma.manufacturingOrder.findUnique({ where: { id: jw3.body?.data?.id }, select: { soId: true, isJobWork: true } })
  check(`…and joins ${C.name}'s job-work order, still job work`, okay(linked) && after?.soId === jwSo.id && after?.isJobWork === true, [linked.status, linked.body?.message, after])

  // ── 8. What a direct job-work MO makes, and uses ──
  console.log('\nWhat a direct job-work MO uses and makes is the customer\'s')
  const plan = await call('GET', `/production/orders/${jwId}/materials`)
  check(`its material plan names ${C.name} as whose material it may use`, okay(plan) && plan.body?.data?.mo?.owner?.id === C.id, [plan.status, plan.body?.data?.mo?.owner])
  const extraTheirs = await call('POST', `/production/orders/${jwId}/extras`, { itemId: theirs.id, qty: 1, reason: 'ZZTEST extra of theirs', ownership: 'CUSTOMER_OWNED' })
  check(`extra of ${C.name}'s material can be asked for on it`, okay(extraTheirs) && extraTheirs.body?.data?.ownerCustomerId === C.id, [extraTheirs.status, extraTheirs.body?.message])
  const extraNotJw = await call('POST', `/production/orders/${notJw.body?.data?.id}/extras`, { itemId: theirs.id, qty: 1, reason: 'ZZTEST extra of theirs', ownership: 'CUSTOMER_OWNED' })
  check('…not on their MO that is not job work', extraNotJw.status === 400 && extraNotJw.body?.code === 'WRONG_OWNER', [extraNotJw.status, extraNotJw.body?.code])
  // Cutting is recorded on the cutting sheet once an MO's stages are set up and
  // sizes issued to a contractor (the whole floor flow), so it is not driven here;
  // its rule reads the same flag as the requisition above.

  const jw4 = await directMo({ purpose: 'CUSTOMER', customerId: C.id, isJobWork: true, release: true })
  const fg = await call('POST', '/finished-goods', { warehouseId: fgStore.id, moId: jw4.body?.data?.id, lines: [{ itemId: colour.item.id, sizeId: S1.id, qty: 2 }] })
  const fgIn = fg.body?.data?.id ? await prisma.stockLedger.findMany({ where: { referenceId: fg.body.data.id, inQty: { gt: 0 } }, select: { ownership: true, ownerCustomerId: true, unitRate: true } }) : []
  check(`garments packed on it come in as ${C.name}'s, at ₹0 of ours`, okay(fg) && fgIn.length > 0 && fgIn.every((r) => r.ownership === 'CUSTOMER_OWNED' && r.ownerCustomerId === C.id && Number(r.unitRate ?? 0) === 0), [fg.status, fg.body?.message, fgIn])
  const tagOn = await call('PATCH', `/garments/orders/${jw4.body?.data?.id}`, { tagGarments: true })
  const tags = await call('POST', `/garments/orders/${jw4.body?.data?.id}/generate`, {})
  const garments = await prisma.garment.findMany({ where: { moId: jw4.body?.data?.id }, select: { ownership: true, ownerCustomerId: true } })
  check(`their garment tags are ${C.name}'s`, okay(tagOn) && okay(tags) && garments.length === 2 && garments.every((g) => g.ownership === 'CUSTOMER_OWNED' && g.ownerCustomerId === C.id), [tagOn.status, tags.status, tags.body?.message, garments])
}

main()
  .catch((e) => {
    fail++
    console.error('FAIL  the run stopped:', e?.message ?? e)
  })
  .finally(async () => {
    console.log(`\n${pass} passed, ${fail} failed`)
    if (fail) process.exitCode = 1
    await prisma.$disconnect()
  })
