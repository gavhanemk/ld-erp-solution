/**
 * Starts the new City and State dropdown lists (Masters → Dropdown Lists,
 * 19 Dec 2026): State gets every GST state and union territory with its own
 * two-digit GST code, so a party's state is picked, never mistyped against
 * its own GSTIN; City gets every city already on a supplier, customer or
 * agent, title-cased and deduped, each with a PIN code to start from — the
 * first one found already on a record in that city — so converting those
 * fields to a dropdown loses nothing already on file.
 *
 * Idempotent — a label already in its list (case-insensitively) is left as
 * it is; its GST or PIN code is filled in only while it has none, so a code
 * corrected by hand here is never overwritten by running this again.
 *
 *   DATABASE_URL=… npx tsx tools/seed-city-state-dropdowns.ts
 */
import { prisma } from '../packages/database/src/index'
import { GST_STATES } from '../apps/api/src/lib/gstStates'

const titleCase = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())

async function seedList(list: string, items: Array<{ label: string; behavesAs: string | null }>) {
  const existing = await prisma.dropdownValue.findMany({ where: { list }, select: { id: true, label: true, behavesAs: true } })
  const byLabel = new Map(existing.map((v) => [v.label.toLowerCase(), v]))
  const base = existing.length
  let sortOrder = existing.length
  let made = 0
  let filled = 0
  for (const { label, behavesAs } of items) {
    const had = byLabel.get(label.toLowerCase())
    if (!had) {
      await prisma.dropdownValue.create({ data: { list, label, behavesAs, sortOrder: sortOrder++, isActive: true } })
      made++
      continue
    }
    if (!had.behavesAs && behavesAs) {
      await prisma.dropdownValue.update({ where: { id: had.id }, data: { behavesAs } })
      filled++
    }
  }
  console.log(`${list}: ${made} added, ${filled} given a code that was missing, ${base} already there.`)
}

async function main() {
  // State: the official list, with its own GST code, so a party's State is
  // always one its GSTIN agrees with.
  const codeOf = new Map(Object.entries(GST_STATES).map(([code, name]) => [name, code]))
  const states = [...new Set(Object.values(GST_STATES))]
    .sort((a, b) => a.localeCompare(b))
    .map((label) => ({ label, behavesAs: codeOf.get(label) ?? null }))
  await seedList('STATE', states)

  // City: every city already typed on a supplier, customer or agent, title-cased
  // and deduped, each with the first PIN code found already on a record there
  // (a broker carries no PIN code of its own, so it names cities only).
  const [suppliers, customers, brokers] = await Promise.all([
    prisma.supplier.findMany({ where: { city: { not: null } }, select: { city: true, pincode: true } }),
    prisma.customer.findMany({ where: { billingCity: { not: null } }, select: { billingCity: true, billingPincode: true } }),
    prisma.broker.findMany({ where: { city: { not: null } }, select: { city: true } }),
  ])
  const raw: Array<{ city: string | null; pincode?: string | null }> = [
    ...suppliers.map((s) => ({ city: s.city, pincode: s.pincode })),
    ...customers.map((c) => ({ city: c.billingCity, pincode: c.billingPincode })),
    ...brokers.map((b) => ({ city: b.city, pincode: null })),
  ]
  const pincodeOf = new Map<string, string>()
  const seen = new Set<string>()
  const cities: string[] = []
  for (const { city, pincode } of raw) {
    if (!city || !city.trim()) continue
    const cased = titleCase(city)
    const key = cased.toLowerCase()
    if (pincode && pincode.trim() && !pincodeOf.has(key)) pincodeOf.set(key, pincode.trim())
    if (seen.has(key)) continue
    seen.add(key)
    cities.push(cased)
  }
  cities.sort((a, b) => a.localeCompare(b))
  await seedList(
    'CITY',
    cities.map((label) => ({ label, behavesAs: pincodeOf.get(label.toLowerCase()) ?? null })),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
