// Sales → Quotation for 60 shirts; the rate comes straight from the BOM's selling price.
const c = S.cfg
const pcs = c.sizes.reduce((a, [, q]) => a + q, 0)
await h.say(`Step 3 · Sales Quotation — ${pcs} ${c.styleName} for ${c.customer}; the rate comes from the BOM`)
await h.go('/sales/quotations')
await h.click('New quotation')
const d = h.dlg()
await h.pick(d.locator('#qt-customer'), c.customerSearch, c.customer)
await h.type(d.locator('#qt-ref'), c.buyerRef)
await h.type(d.locator('#qt-sp'), 'Rohit')
// The item first, as on the order: its style (and the BOM's rate) follow from it.
await h.pick(d.locator('[aria-label="Row 1 item name"]'), c.itemName.split(' — ')[0], c.itemName)
await h.sleep(800)
// A garment made in sizes is quoted size by size (the pieces are what they add
// up to); one with no size run takes the pieces in one box.
if (await d.locator(`[aria-label="Row 1, size ${c.sizes[0][0]}"]`).count()) {
  for (const [size, q] of c.sizes) await h.type(d.locator(`[aria-label="Row 1, size ${size}"]:visible`), String(q))
} else await h.type(d.locator('[aria-label="Row 1 pieces"]'), String(pcs))
await h.beat(2500)
await h.click('Save & mark sent', d)
await h.sleep(2000)
const r = await h.api('GET', '/sales/quotations?q=' + encodeURIComponent(c.buyerRef))
const q = (r.data?.data ?? [])[0]
S.quote = q?.quoteNumber ?? q?.quotationNumber; S.quoteId = q?.id
await h.go('/sales/quotations')
await h.beat(1500)
return `${S.quote} ${q?.status}`
