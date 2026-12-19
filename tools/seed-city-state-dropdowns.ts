/**
 * Starts the new City and State dropdown lists (Masters → Dropdown Lists,
 * 19 Dec 2026): State gets every GST state and union territory, so a party's
 * state is picked, never mistyped against its own GSTIN; City gets every
 * city already on a supplier, customer or agent, title-cased and deduped, so
 * converting those fields to a dropdown loses none of what is already there.
 * Idempotent — a label already in its list (case-insensitively) is left
 * alone, so running this again adds only what is genuinely new.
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

async function seedList(list: string, labels: string[]) {
  const existing = await prisma.dropdownValue.findMany({ where: { list }, select: { label: true } })
  const have = new Set(existing.map((v) => v.label.toLowerCase()))
  const base = existing.length
  let sortOrder = existing.length
  let made = 0
  for (const label of labels) {
    if (have.has(label.toLowerCase())) continue
    have.add(label.toLowerCase())
    await prisma.dropdownValue.create({ data: { list, label, sortOrder: sortOrder++, isActive: true } })
    made++
  }
  console.log(`${list}: ${made} added, ${base} already there, ${base + made} now.`)
}

async function main() {
  // State: the official list, so a party's State is always one GSTINs agree with.
  const states = [...new Set(Object.values(GST_STATES))].sort((a, b) => a.localeCompare(b))
  await seedList('STATE', states)

  // City: every city already typed on a supplier, customer or agent, title-cased and deduped.
  const [suppliers, customers, brokers] = await Promise.all([
    prisma.supplier.findMany({ where: { city: { not: null } }, select: { city: true } }),
    prisma.customer.findMany({ where: { billingCity: { not: null } }, select: { billingCity: true } }),
    prisma.broker.findMany({ where: { city: { not: null } }, select: { city: true } }),
  ])
  const raw = [
    ...suppliers.map((s) => s.city),
    ...customers.map((c) => c.billingCity),
    ...brokers.map((b) => b.city),
  ].filter((c): c is string => Boolean(c && c.trim()))
  const seen = new Set<string>()
  const cities: string[] = []
  for (const c of raw) {
    const cased = titleCase(c)
    const key = cased.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cities.push(cased)
  }
  cities.sort((a, b) => a.localeCompare(b))
  await seedList('CITY', cities)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
