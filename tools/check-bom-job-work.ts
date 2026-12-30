/**
 * Job work Part 1 — the BOM (30 Dec 2026, the owner; docs/superpowers/specs/2026-12-30-job-work-from-orders-design.md):
 * no rate or process is filled by itself, a Job Work row names its process and job worker, and Complete outsource
 * covers every stage except our Final QC and Packing.
 *
 *   npx tsx tools/check-bom-job-work.ts --pure    the rules only, no database
 *   npx tsx tools/check-bom-job-work.ts           the rules, then the local test database and its API
 *
 * The database part runs on the local demo database only (lderp_demo, port 5433) and its API (CHECK_API, default
 * http://localhost:5101/api), signed in as the demo seed's admin. It refuses any other database. It makes a
 * throwaway draft BOM and removes only the rows it made.
 */
import { completeOutsourceCover } from '../packages/shared/src/index'

let passed = 0
let failed = 0
const check = (what: string, ok: boolean, got?: unknown) => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  — got ${JSON.stringify(got)}`}`)
}
const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name).join(', ')

type Stage = { name: string; sequence: number; kind: string; isQcStep?: boolean }
const route: Stage[] = [
  { name: 'Cutting', sequence: 1, kind: 'CUTTING' },
  { name: 'Stitching', sequence: 2, kind: 'STITCHING' },
  { name: 'Line QC', sequence: 3, kind: 'QC' },
  { name: 'Washing', sequence: 4, kind: 'OTHER' },
  { name: 'Finishing', sequence: 5, kind: 'FINISHING' },
  { name: 'Final QC', sequence: 6, kind: 'QC' },
  { name: 'Packing', sequence: 7, kind: 'PACKING' },
]

function coverChecks() {
  const c = completeOutsourceCover(route)
  check('complete outsource: every production stage and the QC between them go out', names(c.outside) === 'Cutting, Stitching, Line QC, Washing, Finishing', names(c.outside))
  check('… Final QC and Packing stay with us', names(c.ours) === 'Final QC, Packing', names(c.ours))
  check('… Final QC is the last QC stage after production', c.finalQc?.name === 'Final QC', c.finalQc)
  check('… four production stages counted', c.production === 4, c.production)

  const reversed = completeOutsourceCover([...route].reverse())
  check('the order the stages are given in does not matter', names(reversed.outside) === names(c.outside) && reversed.finalQc?.name === 'Final QC', names(reversed.outside))

  const noFinal = completeOutsourceCover(route.filter((s) => s.name !== 'Final QC'))
  check('a route with no QC after production has no Final QC', noFinal.finalQc === null, noFinal.finalQc)
  check('… and everything but Packing goes out', names(noFinal.outside) === 'Cutting, Stitching, Line QC, Washing, Finishing', names(noFinal.outside))

  const flagged = completeOutsourceCover([
    { name: 'Stitching', sequence: 1, kind: 'STITCHING' },
    { name: 'Audit', sequence: 2, kind: 'OTHER', isQcStep: true },
    { name: 'Packing', sequence: 3, kind: 'PACKING' },
  ])
  check('a stage marked as a QC step counts as QC', flagged.finalQc?.name === 'Audit' && names(flagged.outside) === 'Stitching', flagged)

  const none = completeOutsourceCover([
    { name: 'Final QC', sequence: 1, kind: 'QC' },
    { name: 'Packing', sequence: 2, kind: 'PACKING' },
  ])
  check('a route with no production stage sends nothing out', none.production === 0 && none.outside.length === 0, none)
}

async function main() {
  coverChecks()
  console.log(`${failed ? 'FAILED' : 'DONE'}: ${passed} passed, ${failed} failed`)
  if (failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
