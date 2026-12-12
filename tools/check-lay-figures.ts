/**
 * The arithmetic of a lay with its rolls recorded (services/sticker/layFigures.ts),
 * without a database (docs/16 Phase 2; prompt S1, S2, S3, E3, E11, E12). From apps/api:
 *
 *   npx tsx ../../tools/check-lay-figures.ts
 */
import { bundlePlan, lotWarning, metres, rollFigures, sizeFigures } from '../apps/api/src/services/sticker/layFigures'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra)}` : ''}`)
}
const RATIO = [
  { sizeId: 's', code: 'S', perPly: 1 },
  { sizeId: 'm', code: 'M', perPly: 2 },
  { sizeId: 'l', code: 'L', perPly: 2 },
  { sizeId: 'xl', code: 'XL', perPly: 1 },
]

// S1: one roll, 12 plies of a 9.20 m marker, 1.20 m damaged, 7.80 m end-bit.
{
  const [r] = rollFigures([{ code: 'PK-0812', received: 119.4, plies: 12, endBit: 7.8, damage: 1.2, short: 0 }], 9.2, 0, 0.05)
  check('S1: used = 12 × 9.20 = 110.40 m', r.used === 110.4, r)
  check('S1: plies 1–12', r.plyFrom === 1 && r.plyTo === 12, r)
  check('S1: the roll balances', r.balanced, r)
  check('S1: the sum reads as R11 says', r.sum === 'PK-0812: 110.40 used + 7.80 end-bit + 1.20 damaged = 119.40 m ✓', r.sum)
  const z = sizeFigures(12, RATIO.map((s) => ({ ...s, rejected: s.code === 'L' ? 1 : 0 })))
  check('S1: 72 cut, 71 good', z.sizes.reduce((s, x) => s + x.cut, 0) === 72 && z.sizes.reduce((s, x) => s + x.good, 0) === 71, z)
  check('S1: S 12, M 24, L 24, XL 12', z.sizes.map((x) => x.cut).join() === '12,24,24,12', z.sizes)
  const b = bundlePlan([r], z.sizes, 12, true)
  check('S1: six bundles S12 M12 M12 L12 L11 XL12', b.map((x) => `${x.sizeCode}${x.qty}`).join(' ') === 'S12 M12 M12 L12 L11 XL12', b)
  check('S1: every bundle plies 1–12 from PK-0812', b.every((x) => x.plyFrom === 1 && x.plyTo === 12 && x.rolls.length === 1 && x.rolls[0].code === 'PK-0812' && x.rolls[0].plies === 12), b)
  check('S1: consumption (110.40 + 1.20) ÷ 72 = 1.55 m a piece', metres((110.4 + 1.2) / 72) === '1.55', (110.4 + 1.2) / 72)
}

// S2 and E3: the end-bit typed as 6.80 m — refused, with the sum.
{
  const [r] = rollFigures([{ code: 'PK-0812', received: 119.4, plies: 12, endBit: 6.8, damage: 1.2, short: 0 }], 9.2, 0, 0.05)
  check('S2: does not balance', !r.balanced, r)
  check('S2: says 110.40 + 6.80 + 1.20 = 118.40 m, but 119.40 m was counted in', r.sum === 'PK-0812: 110.40 used + 6.80 end-bit + 1.20 damaged = 118.40 m, but 119.40 m was counted in', r.sum)
  const [w] = rollFigures([{ code: 'PK-0812', received: 119.4, plies: 12, endBit: 7.76, damage: 1.2, short: 0 }], 9.2, 0, 0.05)
  check('within the 0.05 m lay tolerance it balances', w.balanced, w)
  const [e] = rollFigures([{ code: 'PK-0812', received: 119.4, plies: 12, endBit: 6.6, damage: 1.2, short: 0 }], 9.2, 1, 0.05)
  check('the end allowance per ply adds to used: 12 × (9.20 + 0.01) = 110.52 m', e.used === 110.52, e)
}

// S3: two rolls, A 60.00 m and B 45.20 m, on one lay.
{
  const rolls = rollFigures(
    [
      { code: 'A', received: 60, plies: 6, endBit: 4.5, damage: 0.3, short: 0 },
      { code: 'B', received: 45.2, plies: 4, endBit: 8.4, damage: 0, short: 0 },
    ],
    9.2,
    0,
    0.05,
  )
  check('S3: A plies 1–6, 55.20 m used, balances', rolls[0].plyFrom === 1 && rolls[0].plyTo === 6 && rolls[0].used === 55.2 && rolls[0].balanced, rolls[0])
  check('S3: B plies 7–10, 36.80 m used, balances', rolls[1].plyFrom === 7 && rolls[1].plyTo === 10 && rolls[1].used === 36.8 && rolls[1].balanced, rolls[1])
  const z = sizeFigures(10, RATIO)
  check('S3: 60 pieces, S 10, M 20, L 20, XL 10', z.sizes.map((x) => x.good).join() === '10,20,20,10', z.sizes)
  const on = bundlePlan(rolls, z.sizes, 12, true)
  check('S3 one roll on: 12 bundles', on.length === 12, on.length)
  check('S3 one roll on: each of 6 (from A) or 4 (from B), one roll each', on.every((b) => b.rolls.length === 1 && ((b.rolls[0].code === 'A' && b.qty === 6) || (b.rolls[0].code === 'B' && b.qty === 4))), on)
  const off = bundlePlan(rolls, z.sizes, 10, false)
  check('S3 one roll off, bundle size 10: 6 bundles of 10', off.length === 6 && off.every((b) => b.qty === 10), off)
  check('S3 one roll off: each linked to A (6 plies) and B (4 plies)', off.every((b) => b.rolls.map((r) => `${r.code}${r.plies}`).join() === 'A6,B4'), off)
}

// E11: three rolls from two supplier lots.
{
  const rolls = [
    { code: 'R1', lotNo: 'L017' },
    { code: 'R2', lotNo: 'L017' },
    { code: 'R3', lotNo: 'L018' },
  ]
  check('E11: a warning names both lots', (lotWarning(rolls, true) ?? '').includes('L017, L018'), lotWarning(rolls, true))
  check('E11: one lot, no warning', lotWarning(rolls.slice(0, 2), true) === null)
  const f = rollFigures(
    rolls.map((r) => ({ ...r, received: 50, plies: 5, endBit: 4, damage: 0, short: 0 })),
    9.2,
    0,
    0.05,
  )
  const b = bundlePlan(f, [{ sizeId: 'm', code: 'M', perPly: 1, good: 15 }], 12, true)
  check('E11: with one roll on, no bundle mixes rolls (so no bundle mixes lots)', b.every((x) => x.rolls.length === 1), b)
}

// E12: bundle size larger than a roll's plies, one roll on — smaller bundles for that roll.
{
  const f = rollFigures(
    [
      { code: 'A', received: 30, plies: 3, endBit: 2.4, damage: 0, short: 0 },
      { code: 'B', received: 140, plies: 14, endBit: 11.2, damage: 0, short: 0 },
    ],
    9.2,
    0,
    0.05,
  )
  const b = bundlePlan(f, [{ sizeId: 'm', code: 'M', perPly: 1, good: 17 }], 12, true)
  check('E12: A gives a bundle of 3; B gives 12 and 2', b.map((x) => `${x.rolls[0].code}${x.qty}`).join() === 'A3,B12,B2', b)
  check('E12: ply ranges 1–3, 4–15, 16–17', b.map((x) => `${x.plyFrom}-${x.plyTo}`).join() === '1-3,4-15,16-17', b)
}

// Pieces the plies cannot give are refused.
{
  const z = sizeFigures(12, [{ sizeId: 'l', code: 'L', perPly: 2, cut: 25 }])
  check('more than plies × ratio is refused', z.errors.length === 1 && z.errors[0].includes('24 pieces at most'), z.errors)
  const y = sizeFigures(12, [{ sizeId: 'l', code: 'L', perPly: 2, cut: 22, rejected: 1 }])
  check('fewer cut and a reject: 21 good', y.sizes[0].good === 21, y.sizes)
  const b = bundlePlan(rollFigures([{ code: 'P', received: 120, plies: 12, endBit: 9.6, damage: 0, short: 0 }], 9.2, 0, 0.05), y.sizes, 12, true)
  check('…and the last bundle gives up the three: 12 and 9', b.map((x) => x.qty).join() === '12,9', b)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
