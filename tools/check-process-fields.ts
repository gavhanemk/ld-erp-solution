/**
 * Process fields (docs/16 R31, S8; Phase 4) and the short at a step (§4.3).
 * The first part needs no database: the template's rules, the values' checks,
 * and how a saved entry reads. The second runs on a database on this machine
 * only, in one transaction that is rolled back: an order cut, stitched, washed
 * on our floor and finished at an outside unit. From apps/api:
 *
 *   npx tsx ../../tools/check-process-fields.ts
 *
 * S8: Washing records recipe (a choice), load no. (text), and shrinkage length
 * and width % (numbers 0–15). A save with shrinkage 20 is refused. After
 * "Load no." is renamed, the old entry still reads "Load no.".
 */
import { prisma } from '../packages/database/src/index'
import { dataWords, keyFor, readSnapshot, readTemplate, snapshotOf, templateSchema, type CaptureField } from '../apps/api/src/services/sticker/captureFields'
import { createOperationSchema, updateOperationSchema } from '../apps/api/src/schemas/master.schemas'
import { createSalesOrderSchema, prepareOrder } from '../apps/api/src/routes/sales.routes'
import { createMo, createMoSchema, releaseMo } from '../apps/api/src/routes/production.routes'
import { applyRouting } from '../apps/api/src/services/route.service'
import { createCutting, cuttingSchema } from '../apps/api/src/services/cutting.service'
import {
  decide,
  decideSchema,
  dispatchSchema,
  receive,
  receiveSchema,
  recordWork,
  settleSchema,
  settleShort,
  undoEvent,
  vendorReturn,
  vendorReturnSchema,
  workSchema,
} from '../apps/api/src/services/floor.service'
// Stickers scanned before each send, as on the floor (Step 1): this check is not about stickers.
import { dispatchScanned as dispatch } from './testStickers'
import { approvedBom } from './testBom'

let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra !== undefined ? `  — ${JSON.stringify(extra).slice(0, 400)}` : ''}`)
}
const ROLLBACK = new Error('ROLLBACK')
const local = ['DATABASE_URL', 'DIRECT_URL'].every((n) => {
  const u = process.env[n]
  if (!u) return n === 'DIRECT_URL'
  try {
    return ['localhost', '127.0.0.1'].includes(new URL(u).hostname)
  } catch {
    return false
  }
})
/** The code an action is refused with, or null when it went through. */
async function refusal(fn: () => Promise<unknown>): Promise<{ code: string | null; message: string }> {
  try {
    await fn()
    return { code: null, message: '' }
  } catch (e) {
    const err = e as { code?: string; message?: string; issues?: Array<{ message: string }> }
    return { code: err.code ?? (err.issues ? 'ZOD' : 'ERROR'), message: err.issues?.[0]?.message ?? err.message ?? String(e) }
  }
}

/** S8's washing template, as Process Master sends it. */
const WASHING = [
  { key: 'recipe', label: 'Recipe', type: 'choice', options: ['Enzyme', 'Stone', 'Silicone'], required: true, appliesAt: 'work' },
  { key: 'load_no', label: 'Load no.', type: 'text', required: true, appliesAt: 'work' },
  { key: 'shrink_length', label: 'Shrinkage length', type: 'number', unit: '%', min: 0, max: 15, required: false, appliesAt: 'work' },
  { key: 'shrink_width', label: 'Shrinkage width', type: 'number', unit: '%', min: 0, max: 15, required: false, appliesAt: 'work' },
  { key: 'unit_lot', label: "Unit's lot no.", type: 'text', required: true, appliesAt: 'return' },
  { key: 'dried', label: 'Dried', type: 'yesno', required: true, appliesAt: 'close' },
]

function pure() {
  const t = templateSchema.safeParse(WASHING)
  check("S8's washing template is a valid template", t.success, t.success ? null : t.error.issues)
  const fields = t.success ? t.data : ([] as CaptureField[])
  check('…tidied: a unit kept only on a number, options only on a choice', fields[1]?.unit === null && fields[1]?.options === null && fields[2]?.unit === '%' && fields[0]?.options?.length === 3)
  const issue = (raw: unknown) => {
    const r = templateSchema.safeParse(raw)
    return r.success ? null : r.error.issues[0]?.message ?? '?'
  }
  check('two fields with one key are refused', /share the key/.test(issue([WASHING[0], { ...WASHING[1], key: 'recipe' }]) ?? ''))
  check('two fields with one name are refused', /two fields are called "recipe"/i.test(issue([WASHING[0], { ...WASHING[1], label: 'recipe' }]) ?? ''))
  for (const label of ['Damaged', 'Pieces done', 'Short qty', 'Rework', 'B-grade', 'Received']) {
    check(`a count is never a field: "${label}" refused`, /a count the floor keeps already/.test(issue([{ key: 'x', label, type: 'number', appliesAt: 'work' }]) ?? ''))
  }
  check('a field named like a count only by its key is refused too', /count/.test(issue([{ key: 'damaged', label: 'Faults', type: 'number', appliesAt: 'work' }]) ?? ''))
  check('a choice with one option is refused', /at least two options/.test(issue([{ key: 'c', label: 'C', type: 'choice', options: ['Only'], appliesAt: 'work' }]) ?? ''))
  check('a lowest above the highest is refused', /lowest \(9\) is above the highest \(3\)/.test(issue([{ key: 'n', label: 'N', type: 'number', min: 9, max: 3, appliesAt: 'work' }]) ?? ''))
  check('more than 20 fields are refused', /20 fields/.test(issue(Array.from({ length: 21 }, (_, i) => ({ key: `f${i}`, label: `Field ${i}`, type: 'text', appliesAt: 'work' }))) ?? ''))
  check('a key with capitals or spaces is refused', !!issue([{ key: 'Load No', label: 'Load', type: 'text', appliesAt: 'work' }]))
  check('a stored template that is not one reads as none', readTemplate({ nonsense: true }).length === 0 && readTemplate(null).length === 0)

  const work = (values: Record<string, unknown>, requireFilled = true) => snapshotOf(fields, 'work', values as never, { requireFilled })
  const twenty = work({ recipe: 'Enzyme', load_no: 'L-17', shrink_length: 20 })
  check('S8: shrinkage 20 is refused, saying the range', !twenty.ok && twenty.message === 'Shrinkage length is 0 to 15 %, not 20.', twenty)
  const noRecipe = work({ load_no: 'L-17' })
  check('a required field left empty is refused when work is recorded', !noRecipe.ok && noRecipe.message === 'Fill in Recipe.', noRecipe)
  const noLoad = work({ recipe: 'Stone' })
  check('…in plain words, one full stop after a name ending in one ("Fill in Load no.")', !noLoad.ok && noLoad.message === 'Fill in Load no.', noLoad)
  const lossOnly = work({}, false)
  check('…but not on a save of losses alone', lossOnly.ok && lossOnly.data === null, lossOnly)
  const good = work({ recipe: 'enzyme', load_no: ' L-17 ', shrink_length: '3.5', shrink_width: 2 })
  check(
    'values are saved in their own form, each with its label and unit: a choice in its option’s case, a number from text',
    good.ok &&
      JSON.stringify(good.data) ===
        JSON.stringify([
          { key: 'recipe', label: 'Recipe', unit: null, value: 'Enzyme' },
          { key: 'load_no', label: 'Load no.', unit: null, value: 'L-17' },
          { key: 'shrink_length', label: 'Shrinkage length', unit: '%', value: 3.5 },
          { key: 'shrink_width', label: 'Shrinkage width', unit: '%', value: 2 },
        ]),
    good,
  )
  const stray = work({ recipe: 'Stone', load_no: 'L', colour: 'red' })
  check('a value for a field the process does not have is refused', !stray.ok && /"colour" is not one of this process's fields/.test(stray.message), stray)
  const elsewhere = work({ recipe: 'Stone', load_no: 'L', unit_lot: 'U-1' })
  check('…and so is one asked at another point (the unit’s lot no. is asked when goods come back)', !elsewhere.ok && /"unit_lot"/.test(elsewhere.message), elsewhere)
  const badChoice = work({ recipe: 'Bleach', load_no: 'L' })
  check('a choice not among the options is refused, listing them', !badChoice.ok && badChoice.message === 'Recipe: pick one of Enzyme, Stone, Silicone.', badChoice)
  const close = snapshotOf(fields, 'close', { dried: 'yes' }, { requireFilled: true })
  check('yes or no is saved as yes or no', close.ok && close.data?.[0]?.value === true, close)
  const dateF = templateSchema.parse([{ key: 'd', label: 'Dyed on', type: 'date', appliesAt: 'work' }])
  check('a date must be a date', !snapshotOf(dateF, 'work', { d: '31-12-2026' }, { requireFilled: true }).ok && snapshotOf(dateF, 'work', { d: '2026-12-31' }, { requireFilled: true }).ok)
  check('nothing is asked of a process with no fields, and nothing saved', (() => {
    const r = snapshotOf([], 'work', {}, { requireFilled: true })
    return r.ok && r.data === null
  })())
  check(
    'a saved entry reads in words, as it was saved',
    good.ok && dataWords(good.data) === 'Recipe: Enzyme · Load no.: L-17 · Shrinkage length: 3.5 % · Shrinkage width: 2 %' && dataWords(close.ok ? close.data : null) === 'Dried: Yes',
    good.ok ? dataWords(good.data) : null,
  )
  check('anything else saved reads as nothing', dataWords({ x: 1 }) === null && readSnapshot([{ label: 'A', value: { no: 1 } }]).length === 0)
  check('a new field’s key comes from its label, unique', keyFor('Load no.', []) === 'load_no' && keyFor('Load no.', ['load_no']) === 'load_no_2' && keyFor('3 rinse', []) === 'f_3_rinse')
  const op = createOperationSchema.safeParse({ departmentId: 'x', code: 'W', name: 'Washing', smv: 0, jobWorkRate: 0, captureFields: [{ key: 'done', label: 'Done', type: 'number', appliesAt: 'work' }] })
  check('Process Master refuses a template with a count in it', !op.success && /count the floor keeps/.test(op.error.issues[0]?.message ?? ''), op.success ? null : op.error.issues)
  const cleared = updateOperationSchema.parse({ captureFields: null })
  check('…and clearing it saves an empty list', Array.isArray(cleared.captureFields) && cleared.captureFields.length === 0)
}

async function onDatabase() {
  if (!local) {
    console.log('SKIP  the second part writes (and rolls back), so it runs only against a database on this machine')
    return
  }
  const stamp = Date.now().toString(36).toUpperCase()
  // A style of the brand the order is made under (one order carries one brand): our own LD Cotton Mills brands, the first
  // by name as the brand below, oldest first so the pick does not hang on row order.
  const style = await prisma.style.findFirstOrThrow({
    where: { sizeGroup: { sizes: { some: {} } }, OR: [{ brandId: null }, { brand: { is: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } } }] },
    orderBy: [{ brand: { name: 'asc' } }, { createdAt: 'asc' }],
    include: { sizeGroup: { include: { sizes: true } } },
  })
  const fgTemplate = await prisma.item.findFirstOrThrow({ where: { type: 'FINISHED_GOOD', isActive: true } })
  // A database whose finished goods carry no GST rate (a copy of live): the test item takes one of its rates.
  const anyRate = fgTemplate.taxRateId ? null : await prisma.taxRate.findFirst({ orderBy: { rate: 'desc' }, select: { id: true } })
  const fabric = await prisma.item.findFirstOrThrow({ where: { isActive: true, type: 'RAW_MATERIAL' } })
  const cust = await prisma.customer.findFirstOrThrow({ where: { isActive: true, isBlacklisted: false, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } }, OR: [{ shippingStateCode: { not: null } }, { billingStateCode: { not: null } }] } })
  const brand = await prisma.brand.findFirst({ where: { isActive: true, type: 'LD_COTTON_MILLS', NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } }, orderBy: { name: 'asc' } })
  const company = await prisma.company.findFirstOrThrow({ select: { id: true } })
  const store = await prisma.warehouse.findFirstOrThrow({ where: { isActive: true, departmentId: null } })
  const user = await prisma.user.findFirstOrThrow({ where: { status: 'ACTIVE' } })
  const unit = await prisma.supplier.findFirstOrThrow({ where: { isActive: true, NOT: { name: { contains: 'vhagar', mode: 'insensitive' } } } })
  const cutOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'CUTTING', isActive: true } })
  const sewOp = await prisma.operation.findFirstOrThrow({ where: { kind: 'STITCHING', isActive: true } })
  // Washing in a department of its own, so a send there is counted in, not handed over in the room.
  const washDept = await prisma.department.findFirstOrThrow({ where: { isActive: true, id: { notIn: [sewOp.departmentId, cutOp.departmentId] } } })
  const S = [...style.sizeGroup!.sizes].sort((a, b) => a.sequence - b.sequence)[0]
  const manager = { userId: user.id, mayApprove: true }
  const staff = { userId: user.id, mayApprove: false }

  try {
    await prisma.$transaction(
      async (tx) => {
        // A refusal inside this one transaction is taken back to where it started, as the route's own transaction would be.
        const refused = async (fn: () => Promise<unknown>) => {
          await tx.$executeRawUnsafe('SAVEPOINT refusal')
          const r = await refusal(fn)
          await tx.$executeRawUnsafe(r.code ? 'ROLLBACK TO SAVEPOINT refusal' : 'RELEASE SAVEPOINT refusal')
          return r
        }
        const rFault = await tx.lossReason.create({ data: { name: `ZZ Stitch fault ${stamp}`, appliesTo: 'PIECES', paidBy: 'CONTRACTOR' } })
        const rMissing = await tx.lossReason.create({ data: { name: `ZZ Missing ${stamp}`, appliesTo: 'PIECES', paidBy: 'US' } })
        // The cutting and stitching processes record nothing of their own here, whatever the demo has.
        await tx.operation.updateMany({ where: { id: { in: [cutOp.id, sewOp.id] } }, data: { captureFields: [] } })
        // Washing, made through Process Master's own checks.
        const washing = await tx.operation.create({
          data: createOperationSchema.parse({ departmentId: washDept.id, code: `ZZW${stamp}`.slice(0, 20), name: `ZZ Washing ${stamp}`, smv: 0, jobWorkRate: 0, kind: 'FINISHING', captureFields: WASHING }) as never,
        })
        const brandId = brand?.id ?? (await tx.brand.create({ data: { companyId: company.id, name: `ZZ Fields ${stamp}`, code: `ZZ${stamp.slice(-4)}`, docPrefix: `ZZ${stamp.slice(-2)}`, type: 'LD_COTTON_MILLS' } })).id
        const color = `ZZ Fields ${stamp}`
        await tx.style.update({ where: { id: style.id }, data: { colors: { push: color } } })
        await approvedBom(tx, style.id, color)
        const fg = await tx.item.create({
          data: { code: `ZZ-FGF-${stamp}`, name: 'Fields test shirt', type: 'FINISHED_GOOD', categoryId: fgTemplate.categoryId, uomId: fgTemplate.uomId, styleId: style.id, color, standardRate: 250, hsnCode: fgTemplate.hsnCode ?? '6205', taxRateId: fgTemplate.taxRateId ?? anyRate?.id ?? null },
        })
        const { header, lines } = await prepareOrder(tx, createSalesOrderSchema.parse({ customerId: cust.id, brandId, lines: [{ itemId: fg.id, color, totalQty: 30, unitPrice: 300, sizes: [{ sizeId: S.id, qty: 30 }] }] }))
        const so = await tx.salesOrder.create({ data: { ...header, soNumber: `ZZ-SOF-${stamp}`, status: 'CONFIRMED', createdById: user.id, lines: { create: lines } }, include: { lines: true } })
        const routing = await tx.routing.create({
          data: {
            code: `ZZ-RTF-${stamp}`,
            name: `ZZ-RTF-${stamp}`,
            styleId: style.id,
            steps: {
              create: [
                { sequence: 1, operationId: cutOp.id, departmentId: cutOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 2, operationId: sewOp.id, departmentId: sewOp.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 3, operationId: washing.id, departmentId: washing.departmentId, execution: 'IN_HOUSE', skip: 'WITH_APPROVAL', isQcStep: false },
                { sequence: 4, operationId: washing.id, departmentId: washing.departmentId, execution: 'OUTSOURCED', skip: 'WITH_APPROVAL', isQcStep: false },
              ],
            },
          },
        })
        const draft = await createMo(tx, createMoSchema.parse({ soId: so.id, lines: [{ soLineId: so.lines[0].id, sizes: [{ sizeId: S.id, qty: 30 }] }] }), user.id)
        await applyRouting(tx, draft.id, routing.id)
        const mo = await releaseMo(tx, draft.id)
        const [cut, sew, wash, unitWash] = await tx.mOStep.findMany({ where: { moId: mo.id }, orderBy: { sequence: 'asc' } })
        await tx.materialRequisition.create({
          data: { mrNumber: `ZZ-MRF-${stamp}`, moId: mo.id, departmentId: cutOp.departmentId, status: 'APPROVED', lines: { create: [{ itemId: fabric.id, requestedQty: 50, issuedQty: 50, warehouseId: store.id }] } },
        })
        const lay = await createCutting(tx, mo.id, cuttingSchema.parse({ fabricItemId: fabric.id, fabricUsed: 15, sizes: [{ sizeId: S.id, qty: 30 }], bundleSize: 10 }), user.id)
        const [B1, B2, B3] = await tx.productionBundle.findMany({ where: { cuttingOrderId: lay.id }, orderBy: { bundleNo: 'asc' } })
        const send = async (bundles: Array<{ id: string; qty: number }>, from: string, to: string, extra: object = {}) => {
          const out = await dispatch(tx, mo.id, dispatchSchema.parse({ fromStepId: from, toStepId: to, lines: bundles.map((b) => ({ bundleId: b.id, qty: b.qty })), ...extra }), user.id)
          return tx.processTransfer.findUniqueOrThrow({ where: { id: out.transfer.id }, include: { lines: true } })
        }
        const countIn = (t: Awaited<ReturnType<typeof send>>) => receive(tx, t.id, receiveSchema.parse({ lines: t.lines.map((l) => ({ lineId: l.id, qty: l.dispatchedQty })) }), user.id)
        const eventOf = (out: unknown) => tx.wipEvent.findUniqueOrThrow({ where: { id: (out as { event: { id: string } }).event.id }, include: { entries: true } })
        const held = async (bundleId: string, stepId: string, bucket: 'WIP' | 'SHORT' | 'SCRAPPED') =>
          (await tx.wipEntry.aggregate({ where: { bundleId, stepId, bucket, vendorId: null }, _sum: { qty: true } }))._sum.qty ?? 0

        // ── To washing: cut → stitched → washing; B3 counted in at washing 2 short ──
        await countIn(await send([{ id: B1.id, qty: 10 }, { id: B2.id, qty: 10 }, { id: B3.id, qty: 10 }], cut.id, sew.id))
        await recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B1.id, done: 10 }, { bundleId: B2.id, done: 10 }, { bundleId: B3.id, done: 10 }] }), user.id)
        await countIn(await send([{ id: B1.id, qty: 10 }, { id: B2.id, qty: 10 }], sew.id, wash.id))
        const t3 = await send([{ id: B3.id, qty: 10 }], sew.id, wash.id)
        await receive(tx, t3.id, receiveSchema.parse({ lines: [{ lineId: t3.lines[0].id, qty: 8, shortReasonId: rMissing.id }], close: true }), user.id)

        // ── S8 at washing ──
        const fields = (data: Record<string, unknown>) => workSchema.parse({ lines: [{ bundleId: B1.id, done: 4 }], data })
        const twenty = await refused(() => recordWork(tx, mo.id, wash.id, fields({ recipe: 'Enzyme', load_no: 'L-17', shrink_length: 20 }), user.id))
        check('S8: a washing save with shrinkage 20 is refused', twenty.code === 'BAD_PROCESS_FIELD' && /Shrinkage length is 0 to 15 %, not 20\./.test(twenty.message), twenty)
        const noRecipe = await refused(() => recordWork(tx, mo.id, wash.id, fields({ load_no: 'L-17' }), user.id))
        check('a washing save with no recipe is refused', noRecipe.code === 'BAD_PROCESS_FIELD' && /Fill in Recipe\./.test(noRecipe.message), noRecipe)
        const bare = await refused(() => recordWork(tx, mo.id, wash.id, workSchema.parse({ lines: [{ bundleId: B1.id, done: 4 }] }), user.id))
        check('…and so is one that sends no fields at all', bare.code === 'BAD_PROCESS_FIELD', bare)
        const w1 = await eventOf(await recordWork(tx, mo.id, wash.id, fields({ recipe: 'Stone', load_no: 'L-17', shrink_length: 3, shrink_width: 1.5 }), user.id))
        check(
          'S8: the save keeps each value with its label and unit',
          dataWords(w1.data) === 'Recipe: Stone · Load no.: L-17 · Shrinkage length: 3 % · Shrinkage width: 1.5 %' && readSnapshot(w1.data)[1]?.key === 'load_no',
          w1.data,
        )
        const lossOnly = await refused(() => recordWork(tx, mo.id, wash.id, workSchema.parse({ lines: [{ bundleId: B1.id, damaged: 1, damagedReasonId: rFault.id }] }), user.id))
        check('a save of damaged pieces alone is not asked the recipe', lossOnly.code === null, lossOnly)
        const atSew = await refused(() => recordWork(tx, mo.id, sew.id, workSchema.parse({ lines: [{ bundleId: B1.id, done: 0, rework: 0 }], data: { recipe: 'Stone' } }), user.id))
        check('fields sent to a process that records none are refused (or nothing to record)', atSew.code === 'BAD_PROCESS_FIELD' || atSew.code === 'NOTHING_RECORDED', atSew)

        // ── S8: the label renamed; the old entry still reads "Load no." ──
        await tx.operation.update({
          where: { id: washing.id },
          data: updateOperationSchema.parse({ captureFields: WASHING.map((f) => (f.key === 'load_no' ? { ...f, label: 'Batch no.' } : f)) }) as never,
        })
        const again = await tx.wipEvent.findUniqueOrThrow({ where: { id: w1.id } })
        check('S8: after "Load no." is renamed "Batch no.", the old entry still reads "Load no."', /Load no\.: L-17/.test(dataWords(again.data) ?? '') && !/Batch/.test(dataWords(again.data) ?? ''), again.data)
        const w2 = await eventOf(await recordWork(tx, mo.id, wash.id, fields({ recipe: 'Enzyme', load_no: 'L-18' }), user.id))
        check('…and a new entry reads "Batch no."', dataWords(w2.data) === 'Recipe: Enzyme · Batch no.: L-18', w2.data)

        // ── Short at the step: a reason, a SHORT row; found or written off by a decision ──
        const why = await refused(() => recordWork(tx, mo.id, wash.id, workSchema.parse({ lines: [{ bundleId: B3.id, short: 1 }] }), user.id))
        check('pieces short at the step with no reason are refused, naming the bundle', why.code === 'NO_LOSS_REASON' && why.message.startsWith(`${B3.code}: say why the 1 piece`), why)
        const s1 = await eventOf(await recordWork(tx, mo.id, wash.id, workSchema.parse({ lines: [{ bundleId: B3.id, short: 1, shortReasonId: rMissing.id }] }), user.id))
        check(
          'a short at the step goes from in hand to SHORT there, with its reason',
          s1.entries.some((e) => e.bucket === 'WIP' && e.qty === -1) && s1.entries.some((e) => e.bucket === 'SHORT' && e.qty === 1 && e.lossReasonId === rMissing.id) && !s1.data,
          s1.entries,
        )
        check('B3 at washing: 2 short on the transfer + 1 short at the step = 3 short, 7 in hand', (await held(B3.id, wash.id, 'SHORT')) === 3 && (await held(B3.id, wash.id, 'WIP')) === 7)
        const tooMany = await refused(() => decide(tx, mo.id, wash.id, decideSchema.parse({ from: 'SHORT', to: 'WIP', lines: [{ bundleId: B3.id, qty: 2 }], reason: 'Found under the table' }), manager))
        check("a decision on a step's short cannot take a transfer's short (settled on the transfer)", tooMany.code === 'MORE_THAN_SHORT' && /1 short recorded at .*; 2 more are short on a transfer/.test(tooMany.message), tooMany)
        await decide(tx, mo.id, wash.id, decideSchema.parse({ from: 'SHORT', to: 'WIP', lines: [{ bundleId: B3.id, qty: 1 }], reason: 'Found under the table' }), staff)
        check('a short found goes back in hand (no manager needed)', (await held(B3.id, wash.id, 'WIP')) === 8 && (await held(B3.id, wash.id, 'SHORT')) === 2)
        const s2 = await eventOf(await recordWork(tx, mo.id, wash.id, workSchema.parse({ lines: [{ bundleId: B3.id, short: 1, shortReasonId: rMissing.id }] }), user.id))
        const notManager = await refused(() => decide(tx, mo.id, wash.id, decideSchema.parse({ from: 'SHORT', to: 'SCRAPPED', lines: [{ bundleId: B3.id, qty: 1 }], reason: 'Not found anywhere' }), staff))
        check('writing a short off needs a production manager', notManager.code === 'NEEDS_APPROVAL', notManager)
        await decide(tx, mo.id, wash.id, decideSchema.parse({ from: 'SHORT', to: 'SCRAPPED', lines: [{ bundleId: B3.id, qty: 1 }], reason: 'Not found anywhere' }), manager)
        check('…and a manager writes it off', (await held(B3.id, wash.id, 'SCRAPPED')) === 1 && (await held(B3.id, wash.id, 'SHORT')) === 2)
        const undoS2 = await refused(() => undoEvent(tx, s2.id, 'Wrong bundle', user.id))
        check("undoing a short since written off is refused, not taken from the transfer's short", undoS2.code === 'NOT_ENOUGH_PIECES', undoS2)
        const settle = await refused(() => settleShort(tx, t3.id, settleSchema.parse({ lines: [{ lineId: t3.lines[0].id, qty: 2, outcome: 'LOST', lossReasonId: rMissing.id }], reason: 'Never reached washing' }), manager))
        check("the transfer's own short is still settled on the transfer", settle.code === null && (await tx.processTransfer.findUniqueOrThrow({ where: { id: t3.id } })).status === 'RECEIVED', settle)

        // ── Close: sending on from washing asks what is asked then ──
        // A unit is marked a job worker (Masters → Suppliers) before bundles go to it (Job Work Out, on main).
        await tx.supplier.update({ where: { id: unit.id }, data: { isJobWorker: true } })
        const noDried = await refused(() => send([{ id: B1.id, qty: 4 }], wash.id, unitWash.id, { vendorId: unit.id, rate: 5 }))
        check('sending on from washing without "Dried" is refused', noDried.code === 'BAD_PROCESS_FIELD' && /Fill in Dried\./.test(noDried.message), noDried)
        await send([{ id: B1.id, qty: 4 }, { id: B2.id, qty: 0 }].filter((b) => b.qty), wash.id, unitWash.id, { vendorId: unit.id, rate: 5, data: { dried: true } })
        const sent = await tx.wipEvent.findFirstOrThrow({ where: { moId: mo.id, type: 'DISPATCH', stepId: unitWash.id }, orderBy: { createdAt: 'desc' } })
        check('…and with it, the send keeps "Dried: Yes"', dataWords(sent.data) === 'Dried: Yes', sent.data)

        // ── Return: goods back from the unit ask what is asked then ──
        const jwo = await tx.jobWorkOrder.findFirstOrThrow({ where: { moId: mo.id, stepId: unitWash.id } })
        const noLot = await refused(() => vendorReturn(tx, jwo.id, vendorReturnSchema.parse({ lines: [{ bundleId: B1.id, accepted: 4 }] }), user.id))
        check("goods back from the unit without the unit's lot no. are refused", noLot.code === 'BAD_PROCESS_FIELD' && /Fill in Unit's lot no\.$/.test(noLot.message), noLot)
        const workAtReturn = await refused(() => vendorReturn(tx, jwo.id, vendorReturnSchema.parse({ lines: [{ bundleId: B1.id, accepted: 4 }], data: { unit_lot: 'U-9', recipe: 'Stone' } }), user.id))
        check('…and a field asked at work, sent with goods back, is refused', workAtReturn.code === 'BAD_PROCESS_FIELD' && /"recipe"/.test(workAtReturn.message), workAtReturn)
        const back = await eventOf(await vendorReturn(tx, jwo.id, vendorReturnSchema.parse({ lines: [{ bundleId: B1.id, accepted: 4 }], data: { unit_lot: 'U-9' } }), user.id))
        check("…with it, the return keeps \"Unit's lot no.: U-9\"", dataWords(back.data) === "Unit's lot no.: U-9", back.data)

        // ── The flow's steps carry the template, for the forms ──
        const { flowSummary } = await import('../apps/api/src/services/floorView.service')
        const flow = (await flowSummary(tx as never, mo.id)) as unknown as { steps: Array<{ id: string; captureFields: CaptureField[] }> }
        const washStep = flow.steps.find((s) => s.id === wash.id)
        check("the floor's steps carry their process's fields for the forms", washStep?.captureFields.length === 6 && washStep.captureFields[1].label === 'Batch no.', washStep?.captureFields)
        throw ROLLBACK
      },
      { timeout: 180_000, maxWait: 20_000 },
    )
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  check('nothing the check made was kept', (await prisma.operation.count({ where: { name: { contains: stamp } } })) === 0 && (await prisma.lossReason.count({ where: { name: { contains: stamp } } })) === 0)
}

async function main() {
  pure()
  await onDatabase()
}

main()
  .catch((e) => {
    console.error(String((e as Error).stack ?? e).replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
    fail++
  })
  .finally(async () => {
    console.log(`\n${pass} passed, ${fail} failed`)
    await prisma.$disconnect()
    process.exit(fail ? 1 : 0)
  })
