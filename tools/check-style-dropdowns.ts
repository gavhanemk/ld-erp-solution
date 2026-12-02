/**
 * The style form's dropdowns and fabric link (2 Dec 2026), on the demo
 * database only, through the API, with ZZTEST data:
 *   - Garment / Collar / Sleeve / Fit values in Masters → Dropdown Lists; a
 *     duplicate (other capitals, extra spaces) is refused;
 *   - a style saved with list values (any capitals) keeps the list's spelling;
 *     a value not in its list is refused, naming it;
 *   - a garment type's short code drives a new style's code;
 *   - renaming a list value renames it on the styles that have it;
 *   - "Add values already used on styles": preview, then add;
 *   - the fabric item is saved (fabricItemId), its name shown; a colour
 *     variant is refused; an older typed-fabric style edits fine and keeps it;
 *   - the BOM suggestion gives the style's fabric, or its variant in the colour;
 *   - an import row with an unknown collar gets a row problem; a fabric by code is matched.
 * What it made is removed at the end.
 *
 * From apps/api, with the demo API running:
 *   DATABASE_URL=<demo> E2E_EMAIL=… E2E_PASSWORD=… npx tsx ../../tools/check-style-dropdowns.ts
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
  // A short code of letters only, unlikely to be anybody else's.
  const short = 'Z' + String.fromCharCode(65 + (run.charCodeAt(0) % 26)) + String.fromCharCode(65 + (run.charCodeAt(1) % 26))

  try {
    // ── The four lists ──
    const add = async (list: string, label: string, behavesAs?: string) => {
      const r = await call('POST', '/masters/dropdown-values', { list, label, ...(behavesAs !== undefined ? { behavesAs } : {}) })
      if (r.body?.data?.id) made.values.push(r.body.data.id)
      return r
    }
    const garment = await add('GARMENT_TYPE', `ZZTEST  Kurta ${run}`, short.toLowerCase())
    const collar = await add('COLLAR_TYPE', `ZZTEST Mandarin ${run}`)
    const sleeve = await add('SLEEVE_TYPE', `ZZTEST Full ${run}`)
    const fit = await add('FIT', `ZZTEST Slim ${run}`)
    check('a value is added to each of the four lists', [garment, collar, sleeve, fit].every(okay), [garment, collar, sleeve, fit].map((r) => r.body?.message))
    check('…spaces tidied and the short code in capitals', garment.body?.data?.label === `ZZTEST Kurta ${run}` && garment.body?.data?.behavesAs === short, garment.body?.data)
    const noCode = await add('GARMENT_TYPE', `ZZTEST Waistcoat ${run}`)
    check('a garment type left without a code gets the one its name gives', okay(noCode) && /^[A-Z]{2,3}$/.test(noCode.body?.data?.behavesAs ?? ''), noCode.body?.data)
    const badCode = await add('GARMENT_TYPE', `ZZTEST Badcode ${run}`, 'S1')
    check('a short code that is not 2–3 letters is refused', badCode.status === 400, [badCode.status, badCode.body?.message])
    const dup = await add('COLLAR_TYPE', `  zztest   MANDARIN ${run.toLowerCase()} `)
    check('a duplicate is refused, ignoring capitals and extra spaces', dup.status === 409 && dup.body?.code === 'DUPLICATE', [dup.status, dup.body?.message])
    const otherList = await add('FIT', `ZZTEST Mandarin ${run}`)
    check('…but the same word in another list is fine', okay(otherList), otherList.body?.message)

    const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS' }, select: { id: true, name: true } })
    if (!brand) throw new Error('No LD Cotton Mills brand on the demo')

    // ── A new style with list values ──
    const next = await call('GET', `/masters/styles/next-code?brandId=${brand.id}&category=${encodeURIComponent(`zztest kurta ${run}`)}&season=SS-27`)
    check('the code preview uses the garment type’s short code', okay(next) && String(next.body?.data?.code).includes(`-${short}-27`), next.body?.data)
    const create = await call('POST', '/masters/styles', {
      name: `ZZTEST Dropdown Style ${run}`,
      brandId: brand.id,
      season: 'SS-27',
      category: `zztest kurta ${run.toLowerCase()}`,
      collarType: `ZZTEST MANDARIN ${run}`,
      sleeveType: `ZZTEST Full ${run}`,
      fit: `ZZTEST Slim ${run}`,
    })
    const st = create.body?.data
    if (st?.id) made.styles.push(st.id)
    check('a style is saved with list values in other capitals', okay(create), create.body?.message)
    check('…stored in the list’s spelling', st?.category === `ZZTEST Kurta ${run}` && st?.collarType === `ZZTEST Mandarin ${run}`, st && [st.category, st.collarType])
    check('…and its code takes the short code', String(st?.code ?? '').includes(`-${short}-27`), st?.code)

    const unknown = await call('POST', '/masters/styles', { name: `ZZTEST Unknown ${run}`, brandId: brand.id, category: `ZZTEST Kurta ${run}`, collarType: `ZZTEST Nowhere ${run}` })
    if (unknown.body?.data?.id) made.styles.push(unknown.body.data.id)
    check(
      'a collar not in its list is refused, naming it and the list',
      unknown.status === 400 && unknown.body?.code === 'NOT_IN_DROPDOWN_LIST' && (unknown.body?.message ?? '').includes(`ZZTEST Nowhere ${run}`) && /Collar types/.test(unknown.body?.message ?? ''),
      [unknown.status, unknown.body?.message],
    )

    // ── Rename follows ──
    const rename = await call('PATCH', `/masters/dropdown-values/${collar.body.data.id}`, { label: `ZZTEST Band ${run}` })
    const after = await prisma.style.findUnique({ where: { id: st.id }, select: { collarType: true, code: true } })
    check('renaming a collar type in Dropdown Lists works', okay(rename) && rename.body?.data?.label === `ZZTEST Band ${run}`, rename.body?.message)
    check('…and the style that had it now says the new name', after?.collarType === `ZZTEST Band ${run}`, after?.collarType)
    check('…its code unchanged', after?.code === st.code, after?.code)
    const audit = await prisma.auditLog.count({ where: { entityType: 'Style', entityId: `DROPDOWN-${collar.body.data.id}` } })
    check('…and the change to the styles is in the audit trail', audit === 1, audit)
    const renameClash = await call('PATCH', `/masters/dropdown-values/${fit.body.data.id}`, { label: `zztest mandarin ${run}` })
    check('a rename onto another value of the list is refused', renameClash.status === 409, [renameClash.status, renameClash.body?.message])
    const off = await call('PATCH', `/masters/dropdown-values/${sleeve.body.data.id}`, { isActive: false })
    const stillThere = await prisma.style.findUnique({ where: { id: st.id }, select: { sleeveType: true } })
    check('switching a value off leaves the styles alone', okay(off) && stillThere?.sleeveType === `ZZTEST Full ${run}`, stillThere)
    const keepOff = await call('PATCH', `/masters/styles/${st.id}`, { name: `ZZTEST Dropdown Style ${run} b`, sleeveType: `ZZTEST Full ${run}` })
    check('…and a style that has it still saves with it', okay(keepOff) && keepOff.body?.data?.sleeveType === `ZZTEST Full ${run}`, keepOff.body?.message)
    const newWithOff = await call('POST', '/masters/styles', { name: `ZZTEST Off ${run}`, brandId: brand.id, category: `ZZTEST Kurta ${run}`, sleeveType: `ZZTEST Full ${run}` })
    if (newWithOff.body?.data?.id) made.styles.push(newWithOff.body.data.id)
    check('…but a new style cannot pick it', newWithOff.status === 400 && /switched off/.test(newWithOff.body?.message ?? ''), [newWithOff.status, newWithOff.body?.message])

    // ── An older style, typed before the lists ──
    const old = await prisma.style.create({
      data: {
        code: `ZZT-DDO-${run}`,
        name: `ZZTEST Old Typed ${run}`,
        brandType: 'LD_COTTON_MILLS',
        brandId: brand.id,
        category: `ZZTEST Legacy ${run}`,
        collarType: `ZZTEST oldcollar ${run}`,
        fabricType: `ZZTEST Cotton Poplin ${run}`,
      },
    })
    made.styles.push(old.id)
    const edit = await call('PATCH', `/masters/styles/${old.id}`, {
      name: `ZZTEST Old Typed ${run} edited`,
      category: `ZZTEST Legacy ${run}`,
      collarType: `ZZTEST oldcollar ${run}`,
      fabricItemId: null,
    })
    check('an older style with typed values edits fine', okay(edit), edit.body?.message)
    check('…and keeps its typed garment, collar and fabric', edit.body?.data?.category === `ZZTEST Legacy ${run}` && edit.body?.data?.collarType === `ZZTEST oldcollar ${run}` && edit.body?.data?.fabricType === `ZZTEST Cotton Poplin ${run}`, edit.body?.data && [edit.body.data.category, edit.body.data.collarType, edit.body.data.fabricType])

    // ── Add values already used on styles ──
    const preview = await call('GET', '/masters/dropdown-values/used-on-styles?list=GARMENT_TYPE')
    const legacy = (preview.body?.data?.missing ?? []).find((m: any) => m.label === `ZZTEST Legacy ${run}`)
    check('the preview lists a garment used on styles but not in the list', okay(preview) && !!legacy && legacy.styles === 1, legacy ?? preview.body?.message)
    check('…with the code today’s guess gives (ZZ for ZZTEST…)', legacy?.code === 'ZZ', legacy?.code)
    check('…and never one already there', !(preview.body?.data?.missing ?? []).some((m: any) => m.label === `ZZTEST Kurta ${run}`))
    const valuesBefore = await prisma.dropdownValue.count({ where: { label: `ZZTEST Legacy ${run}` } })
    check('…and the preview adds nothing', valuesBefore === 0, valuesBefore)
    const addUsed = await call('POST', '/masters/dropdown-values/used-on-styles', { list: 'GARMENT_TYPE', labels: [`ZZTEST Legacy ${run}`] })
    const legacyRow = await prisma.dropdownValue.findFirst({ where: { list: 'GARMENT_TYPE', label: `ZZTEST Legacy ${run}` } })
    if (legacyRow) made.values.push(legacyRow.id)
    check('"Add" puts it in the list, with its short code', okay(addUsed) && legacyRow?.behavesAs === 'ZZ', [addUsed.body?.message, legacyRow])
    const preview2 = await call('GET', '/masters/dropdown-values/used-on-styles?list=GARMENT_TYPE')
    check('…and the preview no longer lists it', !(preview2.body?.data?.missing ?? []).some((m: any) => m.label === `ZZTEST Legacy ${run}`))

    // ── Fabric ──
    const fabricCat = await prisma.itemCategory.findFirst({ where: { name: 'Fabric', itemGroup: 'RAW_MATERIALS', parentId: { not: null } }, select: { id: true } })
    const uom = await prisma.uOM.findFirst({ where: { isActive: true }, select: { id: true } })
    const trimItem = await prisma.item.findFirst({ where: { isActive: true, type: 'TRIM', parentItemId: null }, select: { id: true, code: true } })
    if (!fabricCat || !uom) throw new Error('No Raw Materials → Fabric category or unit on the demo')
    const parent = await prisma.item.create({ data: { code: `ZZT-FAB-${run}`, name: `ZZTEST Poplin ${run}`, type: 'RAW_MATERIAL', categoryId: fabricCat.id, uomId: uom.id } })
    made.items.push(parent.id)
    const navy = await prisma.item.create({ data: { code: `ZZT-FAB-${run}/NV`, name: `ZZTEST Poplin ${run} Navy`, type: 'RAW_MATERIAL', categoryId: fabricCat.id, uomId: uom.id, parentItemId: parent.id, color: `ZZTEST Navy ${run}` } })
    made.items.unshift(navy.id)
    const plain = await prisma.item.create({ data: { code: `ZZT-FAP-${run}`, name: `ZZTEST Twill ${run}`, type: 'RAW_MATERIAL', categoryId: fabricCat.id, uomId: uom.id } })
    made.items.push(plain.id)

    const offered = await call('GET', '/masters/styles/fabric-items')
    const offeredIds = new Set((offered.body?.data?.items ?? []).map((i: any) => i.id))
    check('the form offers fabric items: the parent and a plain fabric', okay(offered) && offeredIds.has(parent.id) && offeredIds.has(plain.id), offered.status)
    check('…never a colour variant', !offeredIds.has(navy.id))
    check('…and says where a new fabric is filed (Raw Materials → Fabric)', offered.body?.data?.newFabric?.subCategoryId === fabricCat.id, offered.body?.data?.newFabric)

    const link = await call('PATCH', `/masters/styles/${st.id}`, { fabricItemId: parent.id })
    check('a fabric item is linked to the style', okay(link) && link.body?.data?.fabricItemId === parent.id, link.body?.message)
    check('…its name kept as the style’s fabric', link.body?.data?.fabricType === parent.name, link.body?.data?.fabricType)
    const shown = await call('GET', `/masters/styles/${st.id}`)
    check('…and the style shows the linked fabric', shown.body?.data?.fabricItem?.name === parent.name, shown.body?.data?.fabricItem)
    const listed = await call('GET', `/masters/styles?q=${encodeURIComponent(`ZZTEST Dropdown Style ${run}`)}`)
    check('…in the styles list too', (listed.body?.data ?? []).some((s: any) => s.id === st.id && s.fabricItem?.name === parent.name), listed.status)

    const variant = await call('PATCH', `/masters/styles/${st.id}`, { fabricItemId: navy.id })
    check('a colour variant is refused as a style fabric', variant.status === 400 && variant.body?.code === 'FABRIC_IS_VARIANT', [variant.status, variant.body?.message])
    if (trimItem) {
      const notFabric = await call('PATCH', `/masters/styles/${st.id}`, { fabricItemId: trimItem.id })
      check('an item that is not a fabric is refused', notFabric.status === 400 && notFabric.body?.code === 'NOT_A_FABRIC', [notFabric.status, notFabric.body?.message])
    }

    // An item renamed carries its name to the styles made of it.
    const renamedItem = await call('PATCH', `/masters/items/${plain.id}`, { name: `ZZTEST Twill ${run} renamed` })
    const linkPlain = await call('PATCH', `/masters/styles/${old.id}`, { fabricItemId: plain.id })
    check('an old typed-fabric style takes a fabric item when one is picked', okay(linkPlain) && linkPlain.body?.data?.fabricType === `ZZTEST Twill ${run} renamed`, [renamedItem.status, linkPlain.body?.message, linkPlain.body?.data?.fabricType])
    await call('PATCH', `/masters/items/${plain.id}`, { name: `ZZTEST Twill ${run} again` })
    const followed = await prisma.style.findUnique({ where: { id: old.id }, select: { fabricType: true } })
    check('a fabric item renamed is renamed on its styles', followed?.fabricType === `ZZTEST Twill ${run} again`, followed?.fabricType)
    const unlink = await call('PATCH', `/masters/styles/${old.id}`, { fabricItemId: null })
    check('unlinking clears the linked name', okay(unlink) && unlink.body?.data?.fabricType === null && unlink.body?.data?.fabricItemId === null, unlink.body?.data && [unlink.body.data.fabricItemId, unlink.body.data.fabricType])

    // ── The BOM's fabric line ──
    const sugNavy = await call('GET', `/masters/styles/${st.id}/fabric-for-bom?colour=${encodeURIComponent(`zztest NAVY ${run}`)}`)
    check('the BOM suggestion gives the fabric’s variant in the BOM colour (any capitals)', okay(sugNavy) && sugNavy.body?.data?.itemId === navy.id, sugNavy.body?.data)
    const sugRed = await call('GET', `/masters/styles/${st.id}/fabric-for-bom?colour=${encodeURIComponent(`ZZTEST Red ${run}`)}`)
    check('…nothing for a colour the fabric does not come in, saying so', okay(sugRed) && sugRed.body?.data?.itemId === null && /no ZZTEST Red/.test(sugRed.body?.data?.note ?? ''), sugRed.body?.data)
    await call('PATCH', `/masters/styles/${old.id}`, { fabricItemId: plain.id })
    const sugPlain = await call('GET', `/masters/styles/${old.id}/fabric-for-bom?colour=Anything`)
    check('…and the fabric itself when it has no colours', sugPlain.body?.data?.itemId === plain.id, sugPlain.body?.data)
    const sugNone = await call('GET', `/masters/styles/${newWithOff.body?.data?.id ?? st.id}/fabric-for-bom`)
    check('…the suggestion endpoint answers for a style', okay(sugNone), sugNone.status)

    // ── Import ──
    const wb = new ExcelJS.Workbook()
    const sh = wb.addWorksheet('Styles')
    sh.addRow(['Style Code *', 'Style Name *', 'Brand *', 'Garment Type', 'Fabric', 'Collar Type', 'Fit'])
    sh.addRow([`ZZT-IMA-${run}`, `ZZTEST Import A ${run}`, brand.name, `ZZTEST KURTA ${run}`, plain.code, `ZZTEST Band ${run}`, `ZZTEST Slim ${run}`])
    sh.addRow([`ZZT-IMB-${run}`, `ZZTEST Import B ${run}`, brand.name, `ZZTEST Kurta ${run}`, '', `ZZTEST Unheard ${run}`, ''])
    sh.addRow([`ZZT-IMC-${run}`, `ZZTEST Import C ${run}`, brand.name, `ZZTEST Kurta ${run}`, `ZZTEST No Such Fabric ${run}`, '', ''])
    const file = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')
    const plan = await call('POST', '/masters/styles/import', { fileName: 'zztest-styles.xlsx', file, confirm: false })
    const rows = plan.body?.data?.rows ?? []
    const a = rows.find((r: any) => r.code === `ZZT-IMA-${run}`)
    const b = rows.find((r: any) => r.code === `ZZT-IMB-${run}`)
    const c = rows.find((r: any) => r.code === `ZZT-IMC-${run}`)
    check('an import row with list values and a fabric code has no problem', okay(plan) && a && a.problems.length === 0, a ?? plan.body?.message)
    check(
      'an import row with an unknown collar gets a row problem naming it and the list',
      !!b && b.problems.some((p: string) => p.includes(`ZZTEST Unheard ${run}`) && p.includes('Collar types') && p.includes(`ZZTEST Band ${run}`)),
      b?.problems,
    )
    check('an import row with an unknown fabric gets a row problem', !!c && c.problems.some((p: string) => p.includes(`ZZTEST No Such Fabric ${run}`)), c?.problems)
  } finally {
    // ZZTEST only: what this run made.
    await prisma.style.deleteMany({ where: { id: { in: made.styles } } })
    await prisma.item.deleteMany({ where: { id: { in: made.items }, parentItemId: { not: null } } })
    await prisma.item.deleteMany({ where: { id: { in: made.items } } })
    await prisma.dropdownValue.deleteMany({ where: { id: { in: made.values } } })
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
