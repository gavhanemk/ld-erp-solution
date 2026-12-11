/**
 * The job work checks' own customer order: a ZZTEST customer, a job-work
 * sales order of theirs (made from their own fabric) and its released MO,
 * all made over the API — never VHAGAR's, never another customer's.
 *
 * Uses LD's demo style LD-SH-2601 and the finished item of one of its colours.
 * A released job-work MO of the ZZTEST customer from an earlier run is reused,
 * so the demo database does not fill up with them.
 *
 * `call(method, path, body)` returns { status, body } or { status, json }.
 */

export const ZZTEST_JW_CUSTOMER = 'ZZTEST JW Customer'

const bodyOf = (r) => r?.body ?? r?.json ?? null
const ok = (r) => r.status >= 200 && r.status < 300

export async function makeJobWorkMo(call) {
  const stamp = Date.now().toString().slice(-6)

  // The customer: made once, by name.
  const found = bodyOf(await call('GET', `/masters/customers?limit=5&active=true&q=${encodeURIComponent(ZZTEST_JW_CUSTOMER)}`))?.data ?? []
  let customer = found.find((c) => c.name === ZZTEST_JW_CUSTOMER)
  if (!customer) {
    const made = await call('POST', '/masters/customers', { name: ZZTEST_JW_CUSTOMER, type: 'JOB_WORK', billingStateCode: '27' })
    if (!ok(made)) throw new Error(`Could not make the ZZTEST customer: ${made.status} ${bodyOf(made)?.message}`)
    customer = bodyOf(made).data
  }

  // A released job-work MO of theirs from an earlier run, if there is one.
  const open = bodyOf(await call('GET', `/production/orders?limit=50&status=RELEASED&q=${encodeURIComponent(ZZTEST_JW_CUSTOMER)}`))?.data ?? []
  for (const m of open.filter((x) => x.soId && x.customer === ZZTEST_JW_CUSTOMER)) {
    const full = bodyOf(await call('GET', `/production/orders/${m.id}`))?.data
    if (full?.so?.isJobWork && full.so.customer?.id === customer.id) return { customer, mo: full, made: false }
  }

  // LD's demo shirt style: its sizes, and a colour that has its finished item.
  const styles = bodyOf(await call('GET', '/production/direct/styles'))?.data ?? []
  const style = styles.find((s) => s.code === 'LD-SH-2601')
  if (!style) throw new Error('The demo style LD-SH-2601 is not on this database')
  if (/vhagar/i.test(style.brand?.name ?? '')) throw new Error('LD-SH-2601 is under VHAGAR here: not usable for a test')
  const detail = bodyOf(await call('GET', `/production/direct/styles/${style.id}`))?.data
  const [s1, s2] = detail?.sizes ?? []
  const colour = (detail?.colours ?? []).find((c) => c.item?.id)
  if (!s1 || !s2 || !colour) throw new Error('LD-SH-2601 needs two sizes and a colour with its finished item')
  const sizes = [
    { sizeId: s1.id, qty: 30 },
    { sizeId: s2.id, qty: 20 },
  ]

  const so = await call('POST', '/sales/orders', {
    customerId: customer.id,
    isJobWork: true,
    confirm: true,
    customerPORef: `ZZ-JW-${stamp}`,
    lines: [{ itemId: colour.item.id, color: colour.color, totalQty: 50, unitPrice: 45, sizes }],
  })
  if (!ok(so)) throw new Error(`Could not make the job-work sales order: ${so.status} ${bodyOf(so)?.message}`)
  const order = bodyOf(so).data
  const mo = await call('POST', '/production/orders', { soId: order.id, release: true, lines: [{ soLineId: order.lines[0].id, sizes }] })
  if (!ok(mo)) throw new Error(`Could not make the MO: ${mo.status} ${bodyOf(mo)?.message}`)
  const full = bodyOf(await call('GET', `/production/orders/${bodyOf(mo).data.id}`))?.data
  return { customer, mo: full, made: true }
}
