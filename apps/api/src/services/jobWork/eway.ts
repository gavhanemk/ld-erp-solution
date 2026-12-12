import type { Prisma } from '@prisma/client'
import { getNumericPreference, getPreference } from '../../lib/preferences'
import { isFabricCategory, isThreadCategory } from '../../lib/fabric'

/**
 * Whether goods going out to a job worker need an e-way bill (R12, docs/15 §8.1
 * decision 3), worked out when the challan is saved and frozen on it:
 *
 *   - to another state: needed at any value, and Send out is stopped without it;
 *   - within our state: needed above the limit (a setting, ₹1,00,000), unless
 *     every item is hank, yarn, fabric or garments and the unit is within the
 *     exemption distance (a setting, 50 km). A unit with no distance counts as
 *     further. Missing within the state is a warning only, unless the setting
 *     says to stop, until the CA confirms the rules.
 *
 * Which goods count (docs/15 §9, for the CA): an item filed under a category
 * (or the one above it) named for hank, yarn, thread or fabric, or a finished
 * garment (a finished good). Cut panels and other semi-finished goods take the
 * stricter rule — they need an e-way bill above the limit — until the CA says
 * they count as garments (owner, 11 Dec 2026).
 *
 * `eWayRule` is the rule alone, with no database, so it can be checked case by
 * case (E16–E18); `eWayFor` gathers what it needs.
 */

type Tx = Prisma.TransactionClient

export interface EWayInput {
  /** Two-digit GST state codes; null when not known. */
  ourState: string | null
  theirState: string | null
  /** The consignment's value: quantity × value per unit, every line. */
  value: number
  /** The unit store's distance from our factory; null when not set. */
  distanceKm: number | null
  /** Every item is hank, yarn, fabric or garments. */
  allTextile: boolean
  limit: number
  exemptKm: number
  blockWithinState: boolean
}

export interface EWayResult {
  required: boolean
  /** Send out is refused without the number. */
  blocks: boolean
  /** What the challan prints: why it is or is not needed. */
  reason: string
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

export function eWayRule(i: EWayInput): EWayResult {
  if (i.ourState && i.theirState && i.ourState !== i.theirState) {
    return { required: true, blocks: true, reason: `Needed: going to another state (${i.theirState}), whatever the value` }
  }
  // Their state unknown: counted as needed, never as exempt, and said so.
  const unknown = !i.ourState || !i.theirState
  if (!unknown && i.value <= i.limit) {
    return { required: false, blocks: false, reason: `Not needed: within the state, value ${rupees(i.value)}, not above ${rupees(i.limit)}` }
  }
  if (!unknown && i.allTextile && i.distanceKm != null && i.distanceKm <= i.exemptKm) {
    return {
      required: false,
      blocks: false,
      reason: `Not needed: job work in hank, yarn, fabric or garments within ${i.exemptKm} km (${i.distanceKm} km), value ${rupees(i.value)}`,
    }
  }
  if (unknown) {
    return {
      required: true,
      blocks: false,
      reason: `Needed: the job worker's state is not set in Masters → Suppliers, so it is treated as needed (value ${rupees(i.value)})`,
    }
  }
  const far = i.distanceKm == null ? 'distance not set' : `${i.distanceKm} km`
  return {
    required: true,
    blocks: i.blockWithinState,
    reason: `Needed: within the state, value ${rupees(i.value)}, above ${rupees(i.limit)}${i.allTextile ? `, and the unit is beyond ${i.exemptKm} km (${far})` : ''}`,
  }
}

/** A state code from a stored code, or the first two digits of a GSTIN. */
const stateOf = (code: string | null | undefined, gstin: string | null | undefined) => {
  const c = (code ?? '').trim()
  if (/^\d{2}$/.test(c)) return c
  const g = (gstin ?? '').trim()
  return /^\d{2}/.test(g) ? g.slice(0, 2) : null
}

/** Which of the exemption's goods an item is, or null when none — it then takes the stricter rule. */
export type ExemptGoods = 'HANK_YARN' | 'THREAD' | 'FABRIC' | 'GARMENTS'

type Category = { name: string; parent?: { name: string } | null } | null

/**
 * The one rule for which goods the 50 km exemption covers (docs/15 §9 D), used
 * by the check at Send out and by the report of categories it leaves out:
 * a finished good is garments; filed under a category (or one above it) named
 * for hank or yarn, thread, or fabric, it is that. Cut panels and other
 * semi-finished goods are none of them until the CA says otherwise.
 */
export function exemptGoodsOf(it: { type: string | null; category: Category }): ExemptGoods | null {
  if (it.type === 'SEMI_FINISHED') return null
  if (it.type === 'FINISHED_GOOD') return 'GARMENTS'
  const c = it.category
  if (c && /yarn|hank/i.test(`${c.name} ${c.parent?.name ?? ''}`)) return 'HANK_YARN'
  if (isThreadCategory(c)) return 'THREAD'
  if (isFabricCategory(c)) return 'FABRIC'
  return null
}

/** Every item is hank, yarn, fabric or garments. */
async function textileItems(tx: Tx, itemIds: string[]) {
  const items = await tx.item.findMany({
    where: { id: { in: itemIds } },
    select: { type: true, category: { select: { name: true, parent: { select: { name: true } } } } },
  })
  return items.length > 0 && items.every((it) => exemptGoodsOf(it) !== null)
}

export async function eWayFor(tx: Tx, q: { jobWorkerId: string; toWarehouseId: string | null; value: number; itemIds: string[] }): Promise<EWayResult> {
  const [company, worker, store, limit, exemptKm, blockWithinState, allTextile] = await Promise.all([
    tx.company.findFirst({ select: { stateCode: true, gstin: true } }),
    tx.supplier.findUnique({ where: { id: q.jobWorkerId }, select: { stateCode: true, gstin: true } }),
    q.toWarehouseId ? tx.warehouse.findUnique({ where: { id: q.toWarehouseId }, select: { distanceKm: true } }) : null,
    getNumericPreference('jobWorkEWayLimit', 100000),
    getNumericPreference('jobWorkEWayExemptKm', 50),
    getPreference<boolean>('jobWorkEWayBlockWithinState', false),
    textileItems(tx, q.itemIds),
  ])
  return eWayRule({
    ourState: stateOf(company?.stateCode, company?.gstin),
    theirState: stateOf(worker?.stateCode, worker?.gstin),
    value: q.value,
    distanceKm: store?.distanceKm == null ? null : Number(store.distanceKm),
    allTextile,
    limit,
    exemptKm,
    blockWithinState: blockWithinState === true,
  })
}

/** An e-way bill number is 12 digits; spaces typed between them are taken out. */
export function cleanEWayNo(v: string | null | undefined): string | null {
  const t = (v ?? '').replace(/\s+/g, '')
  return t || null
}
