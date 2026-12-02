/**
 * A style's colours from the Parameter Master's Colour list (2 Dec 2026), on
 * the demo database only, through the API, with ZZTEST data:
 *   - a new style takes master colours, stored in the master's spelling;
 *   - a colour not in the master is refused, naming it;
 *   - an older style with a free-text colour edits fine and keeps it;
 *   - a colour with a finished-goods item cannot be taken off the style;
 *   - the colour check lists "ZZTEST BLACK" against the master's "ZZTEST Black";
 *   - "Use" renames the style colour and its FG item together; a clash is refused
 *     with nothing changed; a different colour is never "renamed";
 *   - an import row with a colour not in the master gets a row problem.
 * What it made is removed at the end.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-style-colours.ts
 */
import { randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import { prisma } from '../packages/database/src/index'

const API = (process.env.E2E_API || 'http://localhost:5105/api').replace(/\/+$/, '')
let pass = 0
let fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}
type Res = { status: number; body: any }
let token = ''
async function call(method: string, path: string, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try {
    j = await r.json()
  } catch {}
  return { status: r.status, body: j }
}
const okay = (r: Res) => r.status >= 200 && r.status < 300

const made = { styles: [] as string[], items: [] as string[], values: [] as string[] }

async function main() {
  const email = process.env.E2E_EMAIL
  const password = process.env.E2E_PASSWORD
  if (!email || !password) {
    console.error('Set E2E_EMAIL and E2E_PASSWORD.')
    process.exitCode = 2
    return
  }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  if (db !== 'lderp_demo') {
    console.error('Refusing to run: not lderp_demo.')
    process.exitCode = 2
    return
  }
  token = (
    await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())
  ).accessToken
  if (!token) throw new Error('login failed')
  const run = randomUUID().slice(0, 5).toUpperCase().replace(/[^A-Z0-9]/g, 'X')

  try {
    // ── The Colours master, read from Styles ──
    const list = await call('GET', '/masters/styles/colours')
    const pid = list.body?.data?.parameterId
    check('the style form reads the Colours master', okay(list) && !!pid && Array.isArray(list.body?.data?.values), list.status)
    const add = async (name: string, code: string) => {
      const r = await call('POST', `/masters/parameters/${pid}/values`, { name, code })
      if (r.body?.data?.id) made.values.push(r.body.data.id)
      return r.body?.data
    }
    const black = await add(`ZZTEST Black ${run}`, `ZB${run}`)
    const navy = await add(`ZZTEST Navy ${run}`, `ZN${run}`)
    const grey = await add(`ZZTEST Grey ${run}`, `ZG${run}`)
    check('three ZZTEST colours are added to the master', !!(black?.id && navy?.id && grey?.id))

    // LD Cotton Mills' own brand, never VHAGAR.
    const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true, name: true } })
    if (!brand) throw new Error('No LD Cotton Mills brand on the demo')

    // ── A new style: master colours, any capitals ──
    const create = await call('POST', '/masters/styles', {
      name: `ZZTEST Colour Style ${run}`,
      brandId: brand.id,
      category: 'Shirt',
      colors: [`zztest black ${run.toLowerCase()}`, `ZZTEST NAVY ${run}`],
    })
    const st = create.body?.data
    if (st?.id) made.styles.push(st.id)
    check('a new style is saved with colours typed in other capitals', okay(create), create.body?.message)
    check('…stored in the master’s spelling', JSON.stringify(st?.colors) === JSON.stringify([black.name, navy.name]), st?.colors)

    const unknown = await call('POST', '/masters/styles', { name: `ZZTEST Unknown ${run}`, brandId: brand.id, category: 'Shirt', colors: [black.name, `ZZTEST Nowhere ${run}`] })
    check(
      'a colour not in the master is refused, naming it',
      unknown.status === 400 && (unknown.body?.message ?? '').includes(`ZZTEST Nowhere ${run}`) && /Masters → Parameters → Colour/.test(unknown.body?.message ?? ''),
      [unknown.status, unknown.body?.message],
    )
    const addLater = await call('PATCH', `/masters/styles/${st.id}`, { colors: [black.name, navy.name, `ZZTEST Elsewhere ${run}`] })
    check('…on an edit too', addLater.status === 400 && (addLater.body?.message ?? '').includes(`ZZTEST Elsewhere ${run}`), [addLater.status, addLater.body?.message])

    // ── An older style, with colours typed before the master ──
    const fg = await prisma.item.findFirst({ where: { type: 'FINISHED_GOOD' }, select: { categoryId: true, uomId: true } })
    if (!fg) throw new Error('No finished-goods item on the demo to copy a category and unit from')
    const old = await prisma.style.create({
      data: { code: `ZZT-OLD-${run}`, name: `ZZTEST Old Style ${run}`, brandType: 'LD_COTTON_MILLS', brandId: brand.id, category: 'Shirt', colors: [`ZZTEST BLACK ${run}`, `ZZTEST Oldfree ${run}`] },
    })
    made.styles.push(old.id)
    const fgItem = await prisma.item.create({
      data: { code: `ZZT-OLD-${run}-BK`, name: `ZZTEST Old Style ${run} BLACK`, type: 'FINISHED_GOOD', categoryId: fg.categoryId, uomId: fg.uomId, styleId: old.id, color: `ZZTEST BLACK ${run}` },
    })
    made.items.push(fgItem.id)
    const edit = await call('PATCH', `/masters/styles/${old.id}`, { name: `ZZTEST Old Style ${run} edited`, colors: [`ZZTEST BLACK ${run}`, `ZZTEST Oldfree ${run}`, navy.name] })
    check('an older style with free-text colours edits fine', okay(edit), edit.body?.message)
    check(
      '…keeps them as they were and takes a master colour beside them',
      JSON.stringify(edit.body?.data?.colors) === JSON.stringify([`ZZTEST BLACK ${run}`, `ZZTEST Oldfree ${run}`, navy.name]),
      edit.body?.data?.colors,
    )
    const withItem = await call('GET', `/masters/styles/colours?styleId=${old.id}`)
    check('the form is told which colours have an FG item', (withItem.body?.data?.items ?? []).some((i: any) => i.code === fgItem.code), withItem.body?.data?.items)
    const drop = await call('PATCH', `/masters/styles/${old.id}`, { colors: [`ZZTEST Oldfree ${run}`, navy.name] })
    check(
      'a colour with a finished-goods item cannot be taken off',
      drop.status === 409 && drop.body?.code === 'STYLE_COLOUR_HAS_ITEM' && (drop.body?.message ?? '').includes(fgItem.code),
      [drop.status, drop.body?.code, drop.body?.message],
    )
    const dropFree = await call('PATCH', `/masters/styles/${old.id}`, { colors: [`ZZTEST BLACK ${run}`, navy.name] })
    check('a colour with no item can be', okay(dropFree) && !dropFree.body?.data?.colors.includes(`ZZTEST Oldfree ${run}`), dropFree.body?.message)

    // ── The colour check ──
    const report = await call('GET', '/masters/styles/colour-check')
    const row = (report.body?.data?.notInMaster ?? []).find((r: any) => r.colour === `ZZTEST BLACK ${run}`)
    check('the colour check lists the old spelling', okay(report) && !!row, report.status)
    check('…with its style, its FG item and the master’s spelling', row?.styles?.some((s: any) => s.id === old.id) && row?.items === 1 && row?.match?.id === black.id, row)
    const unchanged = await prisma.style.findUnique({ where: { id: old.id }, select: { colors: true } })
    check('reading it changes nothing', unchanged?.colors.includes(`ZZTEST BLACK ${run}`) === true, unchanged?.colors)

    const wrong = await call('POST', '/masters/styles/colour-check/use', { colour: `ZZTEST BLACK ${run}`, valueId: navy.id })
    check('"Use" with a different colour is refused', wrong.status === 400 && wrong.body?.code === 'NOT_SAME_COLOUR', [wrong.status, wrong.body?.message])

    const use = await call('POST', '/masters/styles/colour-check/use', { colour: `ZZTEST BLACK ${run}`, valueId: black.id })
    const after = await prisma.style.findUnique({ where: { id: old.id }, select: { colors: true } })
    const itemAfter = await prisma.item.findUnique({ where: { id: fgItem.id }, select: { color: true } })
    check('"Use" renames the style colour to the master’s spelling', okay(use) && after?.colors.includes(black.name) === true && !after?.colors.includes(`ZZTEST BLACK ${run}`), [use.body?.message, after?.colors])
    check('…and its FG item’s colour with it', itemAfter?.color === black.name, itemAfter?.color)
    const report2 = await call('GET', '/masters/styles/colour-check')
    check('…and the check no longer lists it', !(report2.body?.data?.notInMaster ?? []).some((r: any) => r.colour === `ZZTEST BLACK ${run}`))

    // A clash: two FG items, one per spelling — renaming would make one style + colour two items.
    const clashStyle = await prisma.style.create({
      data: { code: `ZZT-CLS-${run}`, name: `ZZTEST Clash Style ${run}`, brandType: 'LD_COTTON_MILLS', brandId: brand.id, category: 'Shirt', colors: [`ZZTEST GREY ${run}`] },
    })
    made.styles.push(clashStyle.id)
    for (const [suffix, color] of [['G1', `ZZTEST GREY ${run}`], ['G2', grey.name]] as const) {
      const i = await prisma.item.create({
        data: { code: `ZZT-CLS-${run}-${suffix}`, name: `ZZTEST Clash ${run} ${suffix}`, type: 'FINISHED_GOOD', categoryId: fg.categoryId, uomId: fg.uomId, styleId: clashStyle.id, color },
      })
      made.items.push(i.id)
    }
    const clash = await call('POST', '/masters/styles/colour-check/use', { colour: `ZZTEST GREY ${run}`, valueId: grey.id })
    const clashAfter = await prisma.style.findUnique({ where: { id: clashStyle.id }, select: { colors: true } })
    check('a rename that would clash is refused', clash.status === 409 && clash.body?.code === 'COLOUR_CLASH', [clash.status, clash.body?.message])
    check('…with nothing changed', clashAfter?.colors[0] === `ZZTEST GREY ${run}`, clashAfter?.colors)

    // ── Import ──
    const wb = new ExcelJS.Workbook()
    const sh = wb.addWorksheet('Styles')
    sh.addRow(['Style Code *', 'Style Name *', 'Brand *', 'Garment Type', 'Colours'])
    sh.addRow([`ZZT-IMA-${run}`, `ZZTEST Import A ${run}`, brand.name, 'Shirt', `${black.name.toUpperCase()}, ${navy.name}`])
    sh.addRow([`ZZT-IMB-${run}`, `ZZTEST Import B ${run}`, brand.name, 'Shirt', `${black.name}, ZZTEST Unheard ${run}`])
    const file = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')
    const plan = await call('POST', '/masters/styles/import', { fileName: 'zztest-styles.xlsx', file, confirm: false })
    const rows = plan.body?.data?.rows ?? []
    const a = rows.find((r: any) => r.code === `ZZT-IMA-${run}`)
    const b = rows.find((r: any) => r.code === `ZZT-IMB-${run}`)
    check('an import row with master colours (any capitals) has no problem', okay(plan) && a && a.problems.length === 0, a ?? plan.body?.message)
    check(
      'an import row with a colour not in the master gets a row problem naming it and the allowed list',
      !!b && b.problems.some((p: string) => p.includes(`ZZTEST Unheard ${run}`) && p.includes('Colours there:') && p.includes(black.name)),
      b?.problems,
    )
    const values = await prisma.parameterValue.count({ where: { name: { equals: `ZZTEST Unheard ${run}`, mode: 'insensitive' } } })
    check('…and nothing is added to the master from a sheet', values === 0, values)
  } finally {
    // ZZTEST only: what this run made.
    await prisma.item.deleteMany({ where: { id: { in: made.items } } })
    await prisma.style.deleteMany({ where: { id: { in: made.styles } } })
    await prisma.parameterValue.deleteMany({ where: { id: { in: made.values }, items: { none: {} } } })
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
