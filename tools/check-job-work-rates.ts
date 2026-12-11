// Which rate a new job work order takes (docs/15, spec §6.7). No database access.
// Run: pnpm --filter api exec tsx ../../tools/check-job-work-rates.ts
import assert from 'node:assert/strict'
import { inForce, levelOf, rateWords, resolveRate, type RateCardLine } from '../apps/api/src/services/jobWork/rates'

let passed = 0
const eq = (got: unknown, want: unknown, what: string) => {
  assert.deepEqual(got, want, what)
  passed++
}

const AMBIKA = 'ambika'
const RAJ = 'raj'
const SHIRT = 'style-shirt'
const KURTA = 'style-kurta'
const PANELS = 'cat-panels' // a subcategory
const SEMI = 'cat-semi' // its main category
const process = { name: 'Embroidery', jobWorkRate: 3, defaultRateBasis: 'PER_PIECE' as const }
const d = (s: string) => new Date(`${s}T10:00:00+05:30`)

let n = 0
const line = (over: Partial<RateCardLine>): RateCardLine => ({
  id: `r${String(++n).padStart(2, '0')}`,
  jobWorkerId: null,
  styleId: null,
  itemCategoryId: null,
  basis: 'PER_PIECE',
  rate: 1,
  lossNormPct: null,
  turnaroundDays: null,
  effectiveFrom: d('2026-04-01'),
  effectiveTo: null,
  isActive: true,
  ...over,
})

const card = [
  line({ id: 'any', rate: 4 }),
  line({ id: 'cat', itemCategoryId: PANELS, rate: 4.25, categoryName: 'Panels' }),
  line({ id: 'style', styleId: SHIRT, rate: 4.4, styleName: 'Formal Shirt' }),
  line({ id: 'jw', jobWorkerId: AMBIKA, rate: 4.5, jobWorkerName: 'Ambika', lossNormPct: 0.5, turnaroundDays: 7 }),
  line({ id: 'jw-cat', jobWorkerId: AMBIKA, itemCategoryId: SEMI, rate: 4.6, jobWorkerName: 'Ambika', categoryName: 'Semi Finished' }),
  line({ id: 'jw-style', jobWorkerId: AMBIKA, styleId: SHIRT, rate: 4.75, jobWorkerName: 'Ambika', styleName: 'Formal Shirt' }),
]
const on = d('2026-12-11')
const pick = (q: Partial<Parameters<typeof resolveRate>[1]>, lines = card) => resolveRate(lines, { jobWorkerId: AMBIKA, on, ...q }, process)

// ── Levels, most specific first ──
eq(levelOf({ jobWorkerId: AMBIKA, styleId: SHIRT, itemCategoryId: PANELS }), 'JOB_WORKER_STYLE', 'a line naming a style is a style line, whatever else it names')
eq(levelOf({ jobWorkerId: null, styleId: null, itemCategoryId: null }), 'ANY', 'a line naming nothing is for any order of the process')
eq(pick({ styleId: SHIRT, categoryIds: [PANELS, SEMI] }).rateCardId, 'jw-style', '1. job worker + style')
eq(pick({ styleId: KURTA, categoryIds: [PANELS, SEMI] }).rateCardId, 'jw-cat', '2. job worker + category (a category above the item counts)')
eq(pick({ styleId: KURTA, categoryIds: ['cat-other'] }).rateCardId, 'jw', '3. job worker')
eq(pick({ jobWorkerId: RAJ, styleId: SHIRT, categoryIds: [PANELS] }).rateCardId, 'style', '4. style (Ambika\'s lines never reach Raj)')
eq(pick({ jobWorkerId: RAJ, styleId: KURTA, categoryIds: [PANELS] }).rateCardId, 'cat', '5. category')
eq(pick({ jobWorkerId: RAJ, styleId: KURTA, categoryIds: ['cat-other'] }).rateCardId, 'any', '6. a line for any order of the process')
const fallback = pick({ jobWorkerId: RAJ }, [])
eq([fallback.rate, fallback.level, fallback.rateCardId], [3, 'PROCESS', null], '7. the process\'s own rate when the card has nothing')
eq(fallback.source, 'Process rate: Embroidery · ₹3.00 a piece', 'its words')

// ── What comes with the rate ──
const jw = pick({ styleId: KURTA })
eq([jw.rate, jw.basis, jw.lossNormPct, jw.turnaroundDays], [4.5, 'PER_PIECE', 0.5, 7], 'rate, basis, loss norm and turnaround come from the line')
eq(jw.source, 'Rate card: Embroidery · Ambika · ₹4.50 a piece', 'the words frozen on the order')
eq(pick({ styleId: SHIRT }).source, 'Rate card: Embroidery · Ambika · Formal Shirt · ₹4.75 a piece', 'with the style named')

// ── Dates and switches ──
eq(inForce(line({ effectiveFrom: d('2026-12-11') }), d('2026-12-11')), true, 'in force from the start of its first day (India time)')
eq(inForce(line({ effectiveFrom: new Date('2026-12-10T19:00:00Z') }), new Date('2026-12-10T19:30:00Z')), true, '00:30 IST on 11 Dec counts as 11 Dec')
eq(inForce(line({ effectiveTo: d('2026-12-11') }), new Date('2026-12-11T18:00:00Z')), true, 'still in force at 23:30 IST on its last day')
eq(inForce(line({ effectiveTo: d('2026-12-10') }), on), false, 'ended the day before')
eq(inForce(line({ effectiveFrom: d('2026-12-12') }), on), false, 'not started yet')
eq(inForce(line({ isActive: false }), on), false, 'switched off')
const expired = [line({ id: 'old', jobWorkerId: AMBIKA, rate: 9, effectiveTo: d('2026-11-30') }), line({ id: 'any2', rate: 4 })]
eq(pick({}, expired).rateCardId, 'any2', 'an ended line is passed over for the next level down')

// ── Two lines at the same level: the later one wins ──
const twice = [
  line({ id: 'a-old', jobWorkerId: AMBIKA, rate: 4, effectiveFrom: d('2026-04-01') }),
  line({ id: 'a-new', jobWorkerId: AMBIKA, rate: 5, effectiveFrom: d('2026-10-01') }),
]
eq(pick({}, twice).rate, 5, 'the line that took effect later')
eq(pick({ on: d('2026-06-01') }, twice).rate, 4, 'on an earlier order date, the one in force then')

// ── No rate anywhere ──
const none = resolveRate([], { jobWorkerId: RAJ, on }, { name: 'Washing', jobWorkRate: null, defaultRateBasis: 'PER_KG' })
eq([none.rate, none.level, none.basis], [null, 'NONE', 'PER_KG'], 'no line and no process rate: no rate, the process\'s basis')
eq(none.source, 'No rate found for Washing. Set the rate before billing.', 'and the order says so')
eq(resolveRate([], { jobWorkerId: RAJ, on }, { ...process, jobWorkRate: 0 }).rate, null, 'a process rate of 0 is not a rate')

// ── Words ──
eq(rateWords(1200, 'LUMP_SUM'), '₹1,200.00 lump sum', 'lump sum')
eq(rateWords(18, 'PER_METRE'), '₹18.00 a metre', 'per metre')

console.log(`${passed} passed, 0 failed`)
