/**
 * Sticker tracking checks against a database (docs/16; prompt §16). Reads
 * only. Phase 1: the trace links agree with the links already on file, every
 * code in them exists, any sticker opens from one scan (S9), and its history
 * walks up and down (S6) — on whatever the database holds. From apps/api,
 * with the database in DATABASE_URL:
 *
 *   npx tsx ../../tools/check-sticker-tracking.ts
 */
import { prisma } from '../packages/database/src/index'
import { plannedLinks } from './backfill-trace-links'
import { findSticker } from '../apps/api/src/services/sticker/lookup'
import { lineage } from '../apps/api/src/services/sticker/traceLinks.service'
import { stickerLink } from '../apps/api/src/services/sticker/resolve'

let pass = 0, fail = 0, skip = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const skipped = (name: string, why: string) => {
  skip++
  console.log(`SKIP  ${name} — ${why}`)
}
// Any address will do: the real one lives in Settings → Company, never in code.
const ADDRESS = 'https://stickers.example.test'
const key = (l: { eventType: string; eventId: string; parentCode: string; childCode: string }) => `${l.eventType}|${l.eventId}|${l.parentCode}|${l.childCode}`

async function main() {
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  console.log(`Checking ${db}\n`)

  // ── 1. The links agree with what is on file ────────────────────────────
  const planned = await plannedLinks()
  const links = await prisma.traceLink.findMany()
  const have = new Map(links.map((l) => [key(l), l]))
  const missing = planned.filter((p) => !have.has(key(p)))
  check(`every link the records call for is written (${planned.length})`, missing.length === 0, missing.slice(0, 5))
  const wrongUndo = planned.filter((p) => {
    const l = have.get(key(p))
    return l && !!l.reversedAt !== !!p.reversedAt
  })
  check('a link is undone exactly when its record was undone (cancelled lay)', wrongUndo.length === 0, wrongUndo.slice(0, 5))
  const wanted = new Set(planned.map(key))
  // A piece sent out and later taken back on a credit note keeps its challan link; nothing else may stand alone.
  const stray = links.filter((l) => !l.reversedAt && !wanted.has(key(l)) && l.eventType !== 'DISPATCH')
  check('no link disagrees with a typed link on file', stray.length === 0, stray.slice(0, 5).map(key))

  // ── 2. Every code in a link is on file ─────────────────────────────────
  const codesOf = (kind: string) => [...new Set(links.flatMap((l) => [l.parentKind === kind ? l.parentCode : null, l.childKind === kind ? l.childCode : null]).filter((c): c is string => !!c))]
  const exist = async (kind: string, count: (codes: string[]) => Promise<number>) => {
    const codes = codesOf(kind)
    if (!codes.length) return skipped(`${kind.toLowerCase()} codes in links exist`, 'no link names one')
    const found = await count(codes)
    check(`${kind.toLowerCase()} codes in links exist (${codes.length})`, found === codes.length, { codes: codes.length, found })
  }
  await exist('PACKAGE', (c) => prisma.stockPackage.count({ where: { code: { in: c } } }))
  await exist('BUNDLE', (c) => prisma.productionBundle.count({ where: { code: { in: c } } }))
  await exist('GARMENT', (c) => prisma.garment.count({ where: { code: { in: c } } }))
  await exist('CARTON', (c) => prisma.fgCarton.count({ where: { code: { in: c } } }))
  await exist('LAY', (c) => prisma.cuttingOrder.count({ where: { cutOrderNumber: { in: c } } }))

  // ── 3. One scan opens any sticker (S9, E26, E27) ───────────────────────
  const opens = async (what: string, input: string, kind: string, id: string) => {
    const s = await findSticker(prisma, input)
    check(`${what}: ${JSON.stringify(input)} opens ${kind}`, s?.kind === kind && s.id === id, s ? { kind: s.kind, code: s.code } : null)
  }
  const pkg = await prisma.stockPackage.findFirst({ where: { code: { startsWith: 'PK-' } }, orderBy: { createdAt: 'asc' }, select: { id: true, code: true } })
  if (pkg) {
    const no = String(Number(pkg.code.slice(3)))
    await opens('package', pkg.code, 'PACKAGE', pkg.id)
    await opens('package, bare number', no, 'PACKAGE', pkg.id)
    await opens('package, typed by hand', `pk ${no}`, 'PACKAGE', pkg.id)
    await opens('package, old six digits', `PK-${no.padStart(6, '0')}`, 'PACKAGE', pkg.id)
    await opens('package, phone link', stickerLink(ADDRESS, pkg.code), 'PACKAGE', pkg.id)
  } else skipped('package scans', 'no package on file')
  const barcoded = await prisma.stockPackage.findFirst({ where: { barcode: { not: null } }, select: { id: true, barcode: true } })
  if (barcoded?.barcode) await opens("package, the supplier's own barcode", barcoded.barcode, 'PACKAGE', barcoded.id)
  else skipped("supplier's barcode", 'no package carries one')
  const roll = await prisma.customerGRNRoll.findFirst({ where: { rollKey: { not: '' } }, select: { rollKey: true, barcode: true } })
  if (roll?.rollKey) {
    const p = await prisma.stockPackage.findFirst({ where: { barcode: { in: [roll.barcode ?? roll.rollKey, roll.rollKey] } }, select: { id: true } })
    if (p) await opens('package, a job-work roll key', roll.rollKey, 'PACKAGE', p.id)
    else skipped('job-work roll key', 'its roll has no sticker')
  } else skipped('job-work roll key', 'no roll on file')
  const garment = await prisma.garment.findFirst({ select: { id: true, code: true } })
  if (garment) {
    await opens('garment', `g-${Number(garment.code.slice(2))}`, 'GARMENT', garment.id)
    await opens('garment, phone link', stickerLink(ADDRESS, garment.code), 'GARMENT', garment.id)
  } else skipped('garment scans', 'no garment on file')
  const carton = await prisma.fgCarton.findFirst({ select: { id: true, code: true } })
  if (carton) await opens('carton, typed short', `ct${Number(carton.code.slice(3))}`, 'CARTON', carton.id)
  else skipped('carton scans', 'no carton on file')
  const bundle = await prisma.productionBundle.findFirst({ orderBy: { createdAt: 'desc' }, select: { id: true, code: true } })
  if (bundle) {
    await opens('bundle, in small letters', bundle.code.toLowerCase(), 'BUNDLE', bundle.id)
    await opens('bundle, phone link', stickerLink(ADDRESS, bundle.code), 'BUNDLE', bundle.id)
  } else skipped('bundle scans', 'no bundle on file')
  const lay = await prisma.cuttingOrder.findFirst({ select: { id: true, cutOrderNumber: true } })
  if (lay) {
    await opens('lay', lay.cutOrderNumber, 'LAY', lay.id)
    await opens('lay, phone link', stickerLink(ADDRESS, lay.cutOrderNumber), 'LAY', lay.id)
  } else skipped('lay scans', 'no lay on file')
  const grn = await prisma.gRN.findFirst({ select: { id: true, grnNumber: true } })
  if (grn) await opens('goods receipt number', grn.grnNumber.toLowerCase(), 'DOCUMENT', grn.id)
  else skipped('document scans', 'no goods receipt on file')
  check('an unknown code opens nothing', (await findSticker(prisma, 'NO-SUCH-CODE-12345')) === null)

  // ── 4. History up and down (S6) ────────────────────────────────────────
  const tagged = links.find((l) => l.eventType === 'TAG' && !l.reversedAt)
  if (tagged) {
    const up = await lineage(prisma, { kind: 'GARMENT', code: tagged.childCode }, 'up', 12)
    check(`garment ${tagged.childCode}: history up reaches its bundle and its lay`, up.some((s) => s.parentKind === 'BUNDLE') && up.some((s) => s.parentKind === 'LAY'), up)
  } else skipped('garment history', 'no garment tagged from a bundle')
  const layLink = links.find((l) => l.eventType === 'BUNDLE' && !l.reversedAt)
  if (layLink) {
    const down = await lineage(prisma, { kind: 'LAY', code: layLink.parentCode }, 'down', 12)
    check(`lay ${layLink.parentCode}: history down lists its bundles`, down.some((s) => s.childCode === layLink.childCode), down.slice(0, 5))
  } else skipped('lay history', 'no lay with bundles')
  const split = links.find((l) => l.eventType === 'SPLIT' && !l.reversedAt)
  if (split) {
    const down = await lineage(prisma, { kind: 'PACKAGE', code: split.parentCode }, 'down', 12)
    const up = await lineage(prisma, { kind: 'PACKAGE', code: split.childCode }, 'up', 12)
    check(`package ${split.parentCode}: history down reaches the piece cut from it`, down.some((s) => s.childCode === split.childCode))
    check(`piece ${split.childCode}: history up reaches the sticker it was cut from`, up.some((s) => s.parentCode === split.parentCode))
  } else skipped('package split history', 'no split on file')
  const depthOne = links.find((l) => !l.reversedAt)
  if (depthOne) {
    const capped = await lineage(prisma, { kind: depthOne.childKind, code: depthOne.childCode }, 'up', 1)
    check('the depth limit holds (1 step)', capped.every((s) => s.depth === 1))
  }

  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`)
}

main()
  .catch((e) => {
    console.error(String((e as Error).message ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
