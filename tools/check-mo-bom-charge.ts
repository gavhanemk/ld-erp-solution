/**
 * An MO on Complete outsource takes the BOM's job worker and job work charge (owner, 2 Jan 2027: "If Job Work Charges
 * are entered in the BOM, they should automatically be prefilled ... without requiring manual re-entry"). Live's
 * LDCM-2627-MO0005 was saved with neither, though its BOM's Complete outsource row says ₹80 and a job worker.
 *
 *   1. A direct draft MO, Complete outsource, job worker and rate left empty: it is saved with the BOM's.
 *   2. Saved again with them still empty: still the BOM's.
 *   3. A rate typed on the MO is kept, not replaced by the BOM's.
 *   4. Its own draft is deleted for good.
 *
 * Through the API, on the TEST COPY only (refuses a vercel address):
 *   E2E_API=http://localhost:5162/api E2E_EMAIL=… E2E_PASSWORD=… BOM_STYLE=LDCM-SHT-2602 npx tsx tools/check-mo-bom-charge.ts
 */
const API = (process.env.E2E_API || 'http://localhost:5162/api').replace(/\/+$/, '')
if (/vercel|ld-erp\./i.test(API)) {
  console.log('Refusing to run against live.')
  process.exit(2)
}
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, got?: unknown) => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}

async function main() {
  const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD }) })).json()
  const call = async (path: string, init: RequestInit = {}) =>
    (await fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' } })).json()

  // The style's approved BOM and its Complete outsource row, as the API reads it.
  const { prisma } = await import('../packages/database/src/index')
  const code = process.env.BOM_STYLE || 'LDCM-SHT-2602'
  const bom = await prisma.bOM.findFirst({
    where: { status: 'APPROVED', style: { code }, costLines: { some: { kind: 'JOB_WORK', completeOutsource: true, value: { gt: 0 } } } },
    select: { styleId: true, colors: true, style: { select: { inHouseBrandId: true, sizeGroup: { select: { sizes: { select: { id: true }, take: 1 } } } } }, costLines: { where: { kind: 'JOB_WORK', completeOutsource: true }, select: { value: true, supplier: { select: { id: true, name: true } } } } },
  })
  // A direct order is made under one of our own brands: the style's, else the first.
  const brandId = bom?.style.inHouseBrandId ?? (await prisma.inHouseBrand.findFirst({ select: { id: true } }))?.id
  await prisma.$disconnect()
  if (!bom) return check(`an approved ${code} BOM with a Complete outsource row`, false)
  const want = { rate: Number(bom.costLines[0].value), worker: bom.costLines[0].supplier?.id ?? null }
  const body = (extra: Record<string, unknown> = {}) => ({
    purpose: 'STOCK',
    brandId,
    makeMode: 'COMPLETE_OUTSOURCE',
    outsourceJobWorkerId: null,
    outsourceRate: null,
    notes: 'ZZTEST check-mo-bom-charge',
    // Ten pieces of the style's first size.
    lines: [{ styleId: bom.styleId, color: bom.colors[0], sizes: [{ sizeId: bom.style.sizeGroup?.sizes[0]?.id ?? '', qty: 10 }] }],
    ...extra,
  })
  const plan = async (id: string) => (await call(`/production/orders/${id}/job-work-plan`)).data as { rate: number | null; jobWorkerId: string | null }

  const made = await call('/production/orders', { method: 'POST', body: JSON.stringify(body()) })
  const id = made.data?.id as string | undefined
  check('the draft MO is made', !!id, made.errors ?? made.message)
  if (!id) return
  try {
    let p = await plan(id)
    check(`made with an empty rate: it takes the BOM's ₹${want.rate}`, p.rate === want.rate, p.rate)
    check("made with no job worker: it takes the BOM's", p.jobWorkerId === want.worker, p.jobWorkerId)

    await call(`/production/orders/${id}`, { method: 'PATCH', body: JSON.stringify(body()) })
    p = await plan(id)
    check("saved again with both empty: still the BOM's rate and job worker", p.rate === want.rate && p.jobWorkerId === want.worker, p)

    await call(`/production/orders/${id}`, { method: 'PATCH', body: JSON.stringify(body({ outsourceRate: want.rate + 7 })) })
    p = await plan(id)
    check('a rate typed on the MO is kept', p.rate === want.rate + 7, p.rate)
  } finally {
    // Cancelled (closed) first, then deleted for good: only its own draft.
    await call(`/production/orders/${id}/close`, { method: 'POST', body: JSON.stringify({ reason: 'test entry: check-mo-bom-charge' }) })
    const gone = await call(`/production/orders/${id}?mode=permanent`, { method: 'DELETE' })
    check('its own draft is deleted', gone.success === true, gone.message)
  }
}

main()
  .catch((e) => {
    fail++
    console.error(e)
  })
  .finally(() => {
    console.log(`\n${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
  })
