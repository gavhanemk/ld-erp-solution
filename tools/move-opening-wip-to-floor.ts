/**
 * One-off: opening work in progress already at the process floors goes onto
 * the Production Floor (docs/superpowers/specs/2026-12-15-opening-wip-on-floor-design.md §10).
 *
 * Before the floor took over, a garment entered as opening stock at a process
 * was posted to the stock ledger at that process's floor store, and Inventory →
 * Process Stock's "Move pieces" moved it between floors by store transfers.
 * This places what is still there on the Production Floor once, the way an
 * opening entry places it now (openingFloor.service), and takes it out of the
 * stock ledger:
 *
 *   - a line whose pieces are all still at its floor goes as its own row (its
 *     date, bundle and order reference, status, brand, owner), and the line
 *     carries its MO and bundle, so it can be taken back on its own later;
 *   - what is left at a floor (pieces brought by "Move pieces", lines partly
 *     moved away) goes as a balance — item, order, size, status, brand and
 *     owner — dated with the earliest of its lines; those lines carry the MO
 *     only (a line has one bundle), so they cannot be taken back row by row;
 *   - each placed row leaves the stock ledger by an OPENING_TO_FLOOR row, at
 *     what the ledger carries it at; no accounting voucher (owner, 15 Dec 2026:
 *     no stock value until packed);
 *   - the original lines stay as the record; no second opening entry is made.
 *
 * Not moved, each listed with where it is and why: rows the floor refuses (no
 * approved BOM, a stage off the route…); pieces at a store or a job worker's
 * store (entered there, or taken there by "Move pieces"); anything that is not
 * a style's garment; and garments at a floor that are not plainly opening
 * pieces (no opening line, other stock coming in there, more than its lines
 * brought in, or a book that does not add up order by order).
 *
 * From apps/api, with the database in DATABASE_URL:
 *
 *   npx tsx ../../tools/move-opening-wip-to-floor.ts                           # dry run: nothing is written
 *   npx tsx ../../tools/move-opening-wip-to-floor.ts --rehearse --user <email> # the move and its checks, rolled back
 *   npx tsx ../../tools/move-opening-wip-to-floor.ts --apply --user <email>    # the move, in one transaction
 *   … --entry OPS-2627-0012 [--entry …]                                       # only the balances holding what those entries brought in
 *
 * --entry is for a check or a trial, never for live: a balance is one item,
 * order, size, status, brand and owner at one floor, so other entries' lines
 * in the same balance move with the ones named.
 *
 * --apply places every row it can in one transaction, all or nothing, checking
 * that the opening pieces at the floors before = pieces placed + pieces left;
 * run again, it finds nothing to move. Floor events, MOs and stock movements
 * are recorded as the --user given; one audit entry is written. A database not
 * on this machine is refused unless APPROVED_FOR_LIVE=yes (the owner's word);
 * its address and password are never printed.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../packages/database/src/index'
import { groupOfType } from '../packages/shared/src/index'
import { runAs } from '../apps/api/src/lib/requestContext'
import { recordAudit } from '../apps/api/src/lib/audit'
import { recordMovement } from '../apps/api/src/services/stock.service'
import { placeOpeningFloor, planOpeningFloor, type GoesTo, type OpeningFloorRow } from '../apps/api/src/services/openingFloor.service'

type Db = PrismaClient | Prisma.TransactionClient
type Status = OpeningFloorRow['status']
type Owner = 'OWNED' | 'CUSTOMER_OWNED'

export const REFERENCE = 'OPENING_TO_FLOOR'
const LOCAL = ['localhost', '127.0.0.1']
const EPS = 0.0005
const r3 = (n: number) => Math.round(n * 1000) / 1000
const sum = <T>(xs: T[], f: (x: T) => number) => r3(xs.reduce((t, x) => t + f(x), 0))
/** Opening stock and "Move pieces" (its store transfers) are how opening pieces came to a floor. */
const OPENING_WAYS_IN = ['OPENING_IMPORT', 'OPENING_CORRECTION', 'STOCK_TRANSFER', 'STOCK_TRANSFER_RECEIVED', 'STOCK_TRANSFER_RETURNED', 'STOCK_TRANSFER_CANCELLED']
const STATUS_WORD: Record<Status, string> = { OK: '', HOLD: 'Hold', REJECTED: 'Rejected', B_GRADE: 'B-Grade' }
const STATUSES = Object.keys(STATUS_WORD) as Status[]
const DOC_WORD: Record<string, string> = {
  GRN: 'goods receipts', CUTTING: 'cutting', JOB_WORK_RETURN: 'job work returns', JOB_WORK_INSPECTION: 'job work inspections', STOCK_COUNT: 'stock counts',
  STOCK_ADJUSTMENT: 'stock adjustments', STOCK_IN: 'stock in', MR_RETURN: 'floor returns', FG_RECEIPT_CANCEL: 'finished goods receipts undone', OPENING_STOCK: "an item's opening stock",
}
const docWords = (types: string[]) => [...new Set(types.map((t) => DOC_WORD[t] ?? (t ? t.replace(/_/g, ' ').toLowerCase() : 'no document')))].join(', ')

/** A slice of stock: one order's pieces of an item, size, grade, share and owner. */
type SliceKey = { itemId: string; sizeId: string | null; grade: string; brandId: string | null; ownership: Owner; ownerCustomerId: string | null; orderNo: string | null }
const keyOf = (x: SliceKey) => [x.itemId, x.sizeId ?? '', x.grade, x.brandId ?? '', x.ownership, x.ownerCustomerId ?? '', x.orderNo ?? ''].join('|')
/** The balance the ledger keeps (the order is written on the rows, not part of it). */
const balanceKeyOf = (x: SliceKey & { warehouseId: string }) => [x.itemId, x.warehouseId, x.sizeId ?? '', x.grade, x.brandId ?? '', x.ownership, x.ownerCustomerId ?? ''].join('|')
type Slice = SliceKey & { warehouseId: string; qty: number; inTypes: string[] }

type Line = SliceKey & {
  id: string
  rowNo: number
  entryId: string
  entryNumber: string
  ref: string
  openingDate: Date
  warehouseId: string
  atFloor: boolean
  processName: string | null
  status: string
  lotNo: string | null
  bundleNo: string | null
  colour: string | null
  moId: string | null
  bundleId: string | null
  qty: number
}

export type MoveRow = SliceKey & {
  n: number
  kind: 'LINE' | 'BALANCE'
  warehouseId: string
  floor: string
  departmentId: string
  itemCode: string
  colour: string | null
  sizeCode: string
  qty: number
  status: Status
  lotNo: string | null
  /** The line itself, or the lines a balance is made of, as "OPS-2627-0012 row 3". */
  lineIds: string[]
  lineRefs: string[]
  entry: { id: string; number: string }
  openingDate: Date
  floorRow: OpeningFloorRow
  goesTo: GoesTo | null
  problems: string[]
}

export type NotMoved = SliceKey & {
  kind: 'STORE' | 'NOT_GARMENT' | 'NOT_OPENING' | 'UNCLEAR'
  /** At a process floor: counted with the opening pieces there (UNCLEAR only). */
  atFloor: boolean
  warehouseId: string
  where: string
  itemCode: string
  sizeCode: string | null
  qty: number
  unit: string
  lineRefs: string[]
  reason: string
}

export type MovePlan = {
  database: string
  scope: string[] | null
  rows: MoveRow[]
  notMoved: NotMoved[]
  totals: { atFloors: number; toMove: number; refusedAtFloors: number }
}

const isOk = (r: MoveRow) => !!r.goesTo && !r.problems.length
const owned = (o: string): Owner => (o === 'CUSTOMER_OWNED' ? 'CUSTOMER_OWNED' : 'OWNED')
const isGarment = (i: { styleId: string | null; type: string }) => !!i.styleId && ['SEMI_FINISHED', 'FINISHED_GOODS'].includes(groupOfType(i.type))

/**
 * What would move and where, and what would not and why. Read only. `entries`
 * narrows it to the balances holding what those opening entries brought in:
 * other entries' lines in the same balance come too.
 */
export async function planMove(db: Db, opts: { entries?: string[] } = {}): Promise<MovePlan> {
  const [{ database }] = await db.$queryRawUnsafe<Array<{ database: string }>>(`SELECT current_database() AS database`)
  const scope = opts.entries?.length ? new Set(opts.entries.map((e) => e.trim().toUpperCase())) : null

  // Every opening line at a process floor, or entered at a process but kept at a store or a unit.
  const raw = await db.openingStockLine.findMany({
    where: {
      openingStock: { reversedAt: null },
      NOT: { dedupeKey: { contains: '|reversed:' } },
      OR: [{ warehouse: { departmentId: { not: null } } }, { departmentId: { not: null } }],
    },
    select: {
      id: true, rowNo: true, openingStockId: true, openingStock: { select: { number: true } }, openingDate: true, itemId: true, warehouseId: true,
      warehouse: { select: { departmentId: true } }, department: { select: { name: true } }, sizeId: true, grade: true, status: true, orderNo: true,
      lotNo: true, bundleNo: true, brandId: true, ownership: true, ownerCustomerId: true, colour: true, moId: true, bundleId: true, qty: true,
    },
  })
  const lines: Line[] = raw.map((l) => ({
    id: l.id, rowNo: l.rowNo, entryId: l.openingStockId, entryNumber: l.openingStock.number, ref: `${l.openingStock.number} row ${l.rowNo}`,
    openingDate: l.openingDate, itemId: l.itemId, warehouseId: l.warehouseId, atFloor: !!l.warehouse.departmentId, processName: l.department?.name ?? null,
    sizeId: l.sizeId, grade: l.grade, status: l.status, orderNo: l.orderNo || null, lotNo: l.lotNo, bundleNo: l.bundleNo, brandId: l.brandId,
    ownership: owned(l.ownership), ownerCustomerId: l.ownerCustomerId, colour: l.colour, moId: l.moId, bundleId: l.bundleId, qty: Number(l.qty),
  }))
  const inScope = (ls: Line[]) => !scope || ls.some((l) => scope.has(l.entryNumber.toUpperCase()))

  // Every balance at a process floor, order by order, and how its pieces came in.
  const slices = (
    await db.$queryRawUnsafe<Array<{ itemId: string; warehouseId: string; sizeId: string | null; grade: string; brandId: string | null; ownership: string; ownerCustomerId: string | null; orderNo: string | null; qty: number; inTypes: string[] | null }>>(
      `SELECT s."itemId", s."warehouseId", s."sizeId", s.grade, s."brandId", s.ownership::text AS ownership, s."ownerCustomerId", NULLIF(s."orderNo", '') AS "orderNo",
              SUM(s."inQty" - s."outQty")::float8 AS qty,
              array_agg(DISTINCT COALESCE(s."referenceType", '')) FILTER (WHERE s."inQty" > 0) AS "inTypes"
         FROM ld_erp.stock_ledger s JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
        WHERE w."departmentId" IS NOT NULL
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
    )
  )
    .map((s): Slice => ({ ...s, ownership: owned(s.ownership), qty: r3(s.qty), inTypes: s.inTypes ?? [] }))
    .filter((s) => Math.abs(s.qty) > EPS)

  // Pieces "Move pieces" took off a floor to a store or a unit.
  const toStores = (
    await db.$queryRawUnsafe<Array<{ itemId: string; warehouseId: string; sizeId: string | null; grade: string; brandId: string | null; ownership: string; ownerCustomerId: string | null; orderNo: string | null; qty: number; numbers: string[]; froms: string[] }>>(
      `SELECT s."itemId", s."warehouseId", s."sizeId", s.grade, s."brandId", s.ownership::text AS ownership, s."ownerCustomerId", NULLIF(s."orderNo", '') AS "orderNo",
              SUM(s."inQty")::float8 AS qty, array_agg(DISTINCT t."transferNumber") AS numbers, array_agg(DISTINCT fw.name) AS froms
         FROM ld_erp.stock_ledger s
         JOIN ld_erp.stock_transfers t ON t.id = s."referenceId"
         JOIN ld_erp.warehouses fw ON fw.id = t."fromWarehouseId"
         JOIN ld_erp.warehouses w ON w.id = s."warehouseId"
        WHERE s."referenceType" = 'STOCK_TRANSFER' AND s."inQty" > 0 AND fw."departmentId" IS NOT NULL AND w."departmentId" IS NULL
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
    )
  ).map((s) => ({ ...s, ownership: owned(s.ownership), qty: r3(s.qty) }))

  const itemIds = [...new Set([...slices.map((s) => s.itemId), ...lines.map((l) => l.itemId), ...toStores.map((s) => s.itemId)])]
  const [items, warehouses] = await Promise.all([
    db.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, code: true, type: true, styleId: true, color: true, uom: { select: { symbol: true } } } }),
    db.warehouse.findMany({
      where: { id: { in: [...new Set([...slices.map((s) => s.warehouseId), ...lines.map((l) => l.warehouseId), ...toStores.map((s) => s.warehouseId)])] } },
      select: { id: true, name: true, kind: true, jobWorkerId: true, departmentId: true },
    }),
  ])
  const itemOf = new Map(items.map((i) => [i.id, i]))
  const placeOf = new Map(warehouses.map((w) => [w.id, w]))
  const sizeIds = [...new Set([...slices, ...lines, ...toStores].map((x) => x.sizeId).filter((s): s is string => !!s))]
  const sizeCode = new Map((await db.size.findMany({ where: { id: { in: sizeIds } }, select: { id: true, code: true } })).map((s) => [s.id, s.code]))
  const garment = (itemId: string) => {
    const i = itemOf.get(itemId)
    return !!i && isGarment(i)
  }
  const group = <T>(xs: T[], k: (x: T) => string) => {
    const m = new Map<string, T[]>()
    for (const x of xs) m.set(k(x), [...(m.get(k(x)) ?? []), x])
    return m
  }

  // The opening lines at the floors that are still in the stock ledger: their pieces are the ones to move.
  // A line placed on its own (it has a bundle) is on the floor already; one placed in a balance keeps counting.
  const provenance = lines.filter((l) => l.atFloor && garment(l.itemId) && !l.bundleId)
  const provOf = group(provenance, keyOf)
  const floorLinesOf = group(lines.filter((l) => l.atFloor), keyOf)
  // A balance with an order showing fewer than none: what is whose there is not plain.
  const badBalance = new Set(slices.filter((s) => s.qty < -EPS).map(balanceKeyOf))
  const atFloorsBySlice = new Map<string, number>()
  for (const s of slices) if (s.qty > EPS && garment(s.itemId) && provOf.has(keyOf(s))) atFloorsBySlice.set(keyOf(s), r3((atFloorsBySlice.get(keyOf(s)) ?? 0) + s.qty))

  const notMoved: NotMoved[] = []
  const describe = (s: SliceKey & { warehouseId: string }) => {
    const w = placeOf.get(s.warehouseId)
    const i = itemOf.get(s.itemId)
    const unit = !!w?.jobWorkerId || w?.kind === 'JOB_WORK'
    return {
      itemId: s.itemId, sizeId: s.sizeId, grade: s.grade, brandId: s.brandId, ownership: s.ownership, ownerCustomerId: s.ownerCustomerId, orderNo: s.orderNo,
      warehouseId: s.warehouseId,
      where: w?.departmentId ? (w?.name ?? 'a floor') : `${w?.name ?? 'a store'} (${unit ? "a job worker's store" : 'a store'})`,
      itemCode: [i?.code, i?.color].filter(Boolean).join(' '),
      sizeCode: s.sizeId ? (sizeCode.get(s.sizeId) ?? null) : null,
      unit: i?.uom?.symbol ?? '',
    }
  }
  const leave = (kind: NotMoved['kind'], s: SliceKey & { warehouseId: string }, qty: number, lineRefs: string[], reason: string, atFloor = false) =>
    notMoved.push({ kind, atFloor, ...describe(s), qty: r3(qty), lineRefs, reason })

  // Each balance at a floor: to move, or not and why.
  const eligible: Slice[] = []
  for (const s of slices) {
    const k = keyOf(s)
    const floor = placeOf.get(s.warehouseId)?.name ?? 'the floor'
    if (!garment(s.itemId)) {
      if (s.qty > EPS && (!scope || inScope(floorLinesOf.get(k) ?? []))) {
        const asset = itemOf.get(s.itemId)?.type === 'FIXED_ASSET'
        leave('NOT_GARMENT', s, s.qty, (floorLinesOf.get(k) ?? []).map((l) => l.ref), asset ? 'a fixed asset kept at the floor, not work in progress.' : `not a garment of a style: it stays as stock at ${floor}, as materials entered at a process do.`)
      }
      continue
    }
    const prov = provOf.get(k) ?? []
    if (!prov.length) {
      if (!scope && s.qty > EPS) leave('NOT_OPENING', s, s.qty, [], `not opening stock: it came in by ${docWords(s.inTypes)}. Left as stock at ${floor}.`)
      continue
    }
    if (!inScope(prov) || s.qty <= EPS) continue
    const refs = prov.map((l) => l.ref)
    const other = s.inTypes.filter((t) => !OPENING_WAYS_IN.includes(t))
    const total = atFloorsBySlice.get(k) ?? 0
    const opened = sum(prov, (l) => l.qty)
    if (badBalance.has(balanceKeyOf(s))) {
      leave('UNCLEAR', s, s.qty, refs, `the stock of this item and size at ${floor} does not add up order by order (one order shows fewer than none), so which pieces are whose is not plain. Left as stock there for a person to sort out (a stock count first).`, true)
    } else if (other.length) {
      leave('UNCLEAR', s, s.qty, refs, `pieces of it also came in at ${floor} another way (${docWords(other)}), so which are opening pieces is not plain. Left as stock there for a person to sort out.`, true)
    } else if (total > opened + EPS) {
      leave('UNCLEAR', s, s.qty, refs, `${total} of it are at the process floors, more than the ${opened} its opening lines brought in, so which are opening pieces is not plain. Left as stock there for a person to sort out.`, true)
    } else eligible.push(s)
  }

  // A line still whole at its floor goes as its own row: every line of that order's pieces there, when the
  // floor holds them all. Otherwise (pieces moved away) nobody can say whose moved: the floor's pieces go as one balance.
  const own = new Map<Slice, Line[]>()
  const ownIds = new Set<string>()
  for (const s of eligible) {
    const here = (provOf.get(keyOf(s)) ?? []).filter((l) => l.warehouseId === s.warehouseId && !l.moId)
    if (here.length && sum(here, (l) => l.qty) <= s.qty + EPS) {
      own.set(s, here)
      for (const l of here) ownIds.add(l.id)
    }
  }

  const rows: MoveRow[] = []
  const sortKey = new Map<MoveRow, string>()
  const add = (s: Slice, kind: MoveRow['kind'], of: Line[], qty: number, status: Status) => {
    const first = [...of].sort((a, b) => a.openingDate.getTime() - b.openingDate.getTime() || a.entryNumber.localeCompare(b.entryNumber) || a.rowNo - b.rowNo)[0]
    const item = itemOf.get(s.itemId)!
    const w = placeOf.get(s.warehouseId)!
    const one = of.length === 1 ? of[0] : null
    const n = rows.length + 1
    const colour = (kind === 'LINE' ? first.colour : null) || item.color || first.colour || ''
    const floorRow: OpeningFloorRow = {
      key: `r${n}`,
      rowNo: n,
      styleId: item.styleId!,
      colour,
      itemId: s.itemId,
      sizeId: s.sizeId!,
      qty,
      departmentId: w.departmentId!,
      unitWarehouseId: null,
      status,
      orderRef: s.orderNo,
      brandId: s.brandId,
      ownerCustomerId: s.ownerCustomerId,
      ownership: s.ownerCustomerId ? 'CUSTOMER' : 'OWNED',
      bundleRef: one?.bundleNo?.trim() || null,
      openingDate: first.openingDate,
    }
    const row: MoveRow = {
      itemId: s.itemId, sizeId: s.sizeId, grade: s.grade, brandId: s.brandId, ownership: s.ownership, ownerCustomerId: s.ownerCustomerId, orderNo: s.orderNo, warehouseId: s.warehouseId,
      n, kind, floor: w.name, departmentId: w.departmentId!, itemCode: item.code, colour: colour || null, sizeCode: s.sizeId ? (sizeCode.get(s.sizeId) ?? '?') : '(none)',
      qty, status, lotNo: one?.lotNo ?? null, lineIds: of.map((l) => l.id), lineRefs: of.map((l) => l.ref),
      entry: { id: first.entryId, number: first.entryNumber }, openingDate: first.openingDate, floorRow, goesTo: null, problems: [],
    }
    rows.push(row)
    sortKey.set(row, `${first.entryNumber}|${String(first.rowNo).padStart(6, '0')}|${kind}|${w.name}`)
  }
  const statusOfGrade = (grade: string, of: Line[]): Status | null =>
    grade === 'A' ? 'OK' : grade === 'B' ? 'B_GRADE' : grade === 'R' ? (of.length && of.every((l) => l.status === 'HOLD') ? 'HOLD' : 'REJECTED') : null
  for (const s of eligible) {
    const prov = provOf.get(keyOf(s)) ?? []
    const mine = own.get(s) ?? []
    for (const l of mine) add(s, 'LINE', [l], l.qty, STATUSES.includes(l.status as Status) ? (l.status as Status) : (statusOfGrade(l.grade, [l]) ?? 'REJECTED'))
    const left = r3(s.qty - sum(mine, (l) => l.qty))
    if (left <= EPS) continue
    // A balance: the order's lines not gone as their own rows (any floor; "Move pieces" carried them about).
    const of = prov.filter((l) => !ownIds.has(l.id))
    const sources = of.length ? of : prov
    const status = statusOfGrade(s.grade, sources)
    if (!status) {
      leave('UNCLEAR', s, left, sources.map((l) => l.ref), `its pieces are graded ${s.grade}, which is not an opening status. Left as stock at ${placeOf.get(s.warehouseId)?.name} for a person to sort out.`, true)
      continue
    }
    add(s, 'BALANCE', sources, left, status)
  }
  // In the order of the entries and their rows, so the list reads as the opening stock did.
  rows.sort((a, b) => sortKey.get(a)!.localeCompare(sortKey.get(b)!))
  rows.forEach((r, i) => {
    r.n = i + 1
    r.floorRow.key = `r${i + 1}`
    r.floorRow.rowNo = i + 1
  })

  // Where each goes, asked of the floor as one entry would be.
  if (rows.length) {
    const decided = await planOpeningFloor(db, rows.map((r) => r.floorRow))
    for (const r of rows) {
      const d = decided.get(r.floorRow.key)
      r.goesTo = d?.goesTo && !d.problems.length ? d.goesTo : null
      r.problems = d?.problems.length ? d.problems : r.goesTo ? [] : ['Where these pieces go on the production floor could not be worked out.']
    }
  }

  // Pieces at a store or a unit: entered there for a process, or taken there by "Move pieces". They stay.
  const storeLines = lines.filter((l) => !l.atFloor && garment(l.itemId) && !l.bundleId && !l.moId)
  const atStore = new Map<string, { s: SliceKey & { warehouseId: string }; came: number; refs: string[]; why: string[] }>()
  const note = (s: SliceKey & { warehouseId: string }, qty: number, refs: string[], why: string) => {
    const k = `${keyOf(s)}|${s.warehouseId}`
    const e = atStore.get(k) ?? { s, came: 0, refs: [], why: [] }
    e.came = r3(e.came + qty)
    e.refs.push(...refs)
    if (!e.why.includes(why)) e.why.push(why)
    atStore.set(k, e)
  }
  for (const l of storeLines) {
    if (!inScope([l])) continue
    note(l, l.qty, [l.ref], `entered at ${l.processName ?? 'a process'} with ${placeOf.get(l.warehouseId)?.name} as its Location, so it is not at a process floor`)
  }
  for (const t of toStores) {
    // The order's lines at the floors, whether still in the ledger or on the floor by now.
    const of = floorLinesOf.get(keyOf(t)) ?? []
    if (!garment(t.itemId) || !of.length || !inScope(of)) continue
    note(t, t.qty, of.map((l) => l.ref), `moved off ${t.froms.join(', ')} to ${placeOf.get(t.warehouseId)?.name} by Move pieces (${t.numbers.join(', ')})`)
  }
  if (atStore.size) {
    const there = await db.$queryRawUnsafe<Array<SliceKey & { warehouseId: string; ownership: string; qty: number }>>(
      `SELECT s."itemId", s."warehouseId", s."sizeId", s.grade, s."brandId", s.ownership::text AS ownership, s."ownerCustomerId", NULLIF(s."orderNo", '') AS "orderNo",
              SUM(s."inQty" - s."outQty")::float8 AS qty
         FROM ld_erp.stock_ledger s WHERE s."warehouseId" = ANY($1::text[]) AND s."itemId" = ANY($2::text[])
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
      [...new Set([...atStore.values()].map((e) => e.s.warehouseId))],
      [...new Set([...atStore.values()].map((e) => e.s.itemId))],
    )
    const have = new Map(there.map((t) => [`${keyOf({ ...t, ownership: owned(t.ownership) })}|${t.warehouseId}`, r3(t.qty)]))
    for (const [k, e] of atStore) {
      const qty = Math.min(have.get(k) ?? 0, e.came)
      if (qty > EPS) leave('STORE', e.s, qty, [...new Set(e.refs)], `${e.why.join('; ')}. It stays as stock there.`)
    }
  }

  notMoved.sort((a, b) => (a.lineRefs[0] ?? '~').localeCompare(b.lineRefs[0] ?? '~') || a.where.localeCompare(b.where) || a.itemCode.localeCompare(b.itemCode))
  const ok = rows.filter(isOk)
  const unclear = notMoved.filter((x) => x.atFloor)
  const totals = {
    atFloors: r3(sum(rows, (r) => r.qty) + sum(unclear, (x) => x.qty)),
    toMove: sum(ok, (r) => r.qty),
    refusedAtFloors: r3(sum(rows.filter((r) => !isOk(r)), (r) => r.qty) + sum(unclear, (x) => x.qty)),
  }
  // Every opening piece at a floor is either a row or left, once.
  const counted = sum(
    slices.filter((s) => s.qty > EPS && garment(s.itemId) && provOf.has(keyOf(s)) && inScope(provOf.get(keyOf(s))!)),
    (s) => s.qty,
  )
  if (Math.abs(counted - totals.atFloors) > EPS) throw new Error(`The plan does not add up: ${counted} opening pieces at the floors, ${totals.atFloors} planned. Nothing was written.`)
  return { database, scope: scope ? [...scope] : null, rows, notMoved, totals }
}

export type Applied = {
  plan: MovePlan
  placed: Array<{ row: MoveRow; moId: string; moNumber: string; bundleId: string; code: string }>
  mos: Array<{ id: string; moNumber: string; made: boolean }>
  /** Rows the floor refused when their turn came (an earlier entry's pieces took the room). */
  dropped: MoveRow[]
  totals: { before: number; placed: number; left: number; onFloor: number; atFloorsAfter: number; againToMove: number }
}

/**
 * The move, inside the caller's transaction: the rows placed entry by entry
 * (each balance under the opening entry of its earliest line), each taken out
 * of the stock ledger, the lines pointed at what they became; then the totals
 * checked. Any difference throws, so the caller's transaction is rolled back.
 */
export async function applyMove(tx: Prisma.TransactionClient, opts: { entries?: string[]; userId: string }): Promise<Applied> {
  const plan = await planMove(tx, opts)
  const go = plan.rows.filter(isOk)
  const placed: Applied['placed'] = []
  const mos = new Map<string, { id: string; moNumber: string; made: boolean }>()
  const dropped: MoveRow[] = []
  const byEntry = new Map<string, MoveRow[]>()
  for (const r of go) byEntry.set(r.entry.id, [...(byEntry.get(r.entry.id) ?? []), r])
  const order = [...byEntry.values()].sort(
    (a, b) => Math.min(...a.map((r) => r.openingDate.getTime())) - Math.min(...b.map((r) => r.openingDate.getTime())) || a[0].entry.number.localeCompare(b[0].entry.number),
  )
  for (const rows of order) {
    const entry = rows[0].entry
    // Asked again on what is placed so far; a row whose room an earlier entry took is left, saying so.
    const now = await planOpeningFloor(tx, rows.map((r) => r.floorRow))
    const ready = rows.filter((r) => {
      const d = now.get(r.floorRow.key)
      if (d?.goesTo && !d.problems.length) return true
      r.goesTo = null
      r.problems = d?.problems.length ? d.problems : ['Where these pieces go on the production floor could not be worked out.']
      dropped.push(r)
      return false
    })
    if (!ready.length) continue
    const done = await placeOpeningFloor(tx, ready.map((r) => r.floorRow), entry, opts.userId)
    for (const m of done.mos) mos.set(m.id, { ...m, made: m.made || !!mos.get(m.id)?.made })
    for (const r of ready) {
      const p = done.placed.get(r.floorRow.key)
      if (!p) throw new Error(`${r.lineRefs.join(', ')} was not placed on the production floor. Nothing was written.`)
      const moNumber = done.mos.find((m) => m.id === p.moId)?.moNumber ?? ''
      // Out of the stock ledger, at what the ledger carries it at: the floor carries no value until packed.
      await recordMovement(tx, {
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        ownership: r.ownership,
        ownerCustomerId: r.ownerCustomerId,
        sizeId: r.sizeId,
        grade: r.grade,
        brandId: r.brandId,
        transactionType: 'OPENING',
        direction: 'OUT',
        qty: r.qty,
        referenceType: REFERENCE,
        referenceId: entry.id,
        batchNumber: r.lotNo,
        orderNo: r.orderNo,
        notes: `${r.kind === 'LINE' ? r.lineRefs[0] : `balance of ${r.lineRefs.join(', ')}`} moved to the production floor: ${moNumber} bundle ${p.code}`.slice(0, 500),
        stickers: 'caller',
      })
      // The original lines stay the record, pointed at what they became: a line its MO and bundle, a balance's lines the MO.
      if (r.kind === 'LINE') await tx.openingStockLine.update({ where: { id: r.lineIds[0] }, data: { moId: p.moId, bundleId: p.bundleId } })
      else await tx.openingStockLine.updateMany({ where: { id: { in: r.lineIds }, moId: null }, data: { moId: p.moId } })
      placed.push({ row: r, moId: p.moId, moNumber, bundleId: p.bundleId, code: p.code })
    }
  }

  // The totals: before = placed + left; the pieces are on the floor; the floors hold only what was left; nothing more to move.
  const before = plan.totals.atFloors
  const placedQty = sum(placed, (p) => p.row.qty)
  const left = r3(plan.totals.refusedAtFloors + sum(dropped, (r) => r.qty))
  const onFloor = placed.length
    ? Number((await tx.wipEntry.aggregate({ where: { bundleId: { in: placed.map((p) => p.bundleId) }, eventType: 'OPENING' }, _sum: { qty: true } }))._sum.qty ?? 0)
    : 0
  // The floors' stock after, for exactly the balances planned: the rows' and those left as not plainly opening.
  const watched = [...plan.rows, ...plan.notMoved.filter((x) => x.atFloor)]
  const watchedKeys = new Set(watched.map((w) => `${keyOf(w)}|${w.warehouseId}`))
  const afterRows = watched.length
    ? await tx.$queryRawUnsafe<Array<SliceKey & { warehouseId: string; ownership: string; qty: number }>>(
        `SELECT s."itemId", s."warehouseId", s."sizeId", s.grade, s."brandId", s.ownership::text AS ownership, s."ownerCustomerId", NULLIF(s."orderNo", '') AS "orderNo",
                SUM(s."inQty" - s."outQty")::float8 AS qty
           FROM ld_erp.stock_ledger s WHERE s."warehouseId" = ANY($1::text[]) AND s."itemId" = ANY($2::text[])
          GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
        [...new Set(watched.map((k) => k.warehouseId))],
        [...new Set(watched.map((k) => k.itemId))],
      )
    : []
  const atFloorsAfter = sum(
    afterRows.filter((a) => a.qty > EPS && watchedKeys.has(`${keyOf({ ...a, ownership: owned(a.ownership) })}|${a.warehouseId}`)),
    (a) => a.qty,
  )
  const again = await planMove(tx, opts)
  const againToMove = again.totals.toMove
  const totals = { before, placed: placedQty, left, onFloor, atFloorsAfter, againToMove }
  const wrong = [
    Math.abs(before - (placedQty + left)) > EPS && `the opening pieces at the floors before (${before}) are not the pieces placed (${placedQty}) plus those left (${left})`,
    Math.abs(onFloor - placedQty) > EPS && `the floor holds ${onFloor} opening pieces for the bundles made, not ${placedQty}`,
    Math.abs(atFloorsAfter - left) > EPS && `the floors' stock for these pieces is ${atFloorsAfter} after, not the ${left} left`,
    againToMove > EPS && `a second run would still move ${againToMove} pieces`,
  ].filter(Boolean)
  if (wrong.length) throw new Error(`The totals do not agree, so nothing was changed: ${wrong.join('; ')}.`)
  return { plan, placed, mos: [...mos.values()], dropped, totals }
}

// ─── Printing, in plain words ─────────────────────────────────────

const pcs = (n: number, unit = 'pcs') => `${n} ${unit}`
const ownerWords = (r: { ownerCustomerId: string | null }) => (r.ownerCustomerId ? " · customer's material" : '')
const rowWhat = (r: MoveRow) =>
  `${r.kind === 'LINE' ? r.lineRefs[0] : `balance of ${r.lineRefs.join(', ')}`} · ${r.itemCode}${r.colour ? ` ${r.colour}` : ''} · size ${r.sizeCode} · ${pcs(r.qty)}${r.status !== 'OK' ? ` · ${STATUS_WORD[r.status]}` : ''}${r.orderNo ? ` · ref ${r.orderNo}` : ''}${ownerWords(r)} · at ${r.floor}`
const leftWhat = (x: NotMoved) =>
  `${x.where} · ${x.itemCode}${x.sizeCode ? ` · size ${x.sizeCode}` : ''} · ${pcs(x.qty, x.unit || 'pcs')}${x.orderNo ? ` · ref ${x.orderNo}` : ''}${x.lineRefs.length ? ` (${x.lineRefs.slice(0, 4).join(', ')}${x.lineRefs.length > 4 ? ` and ${x.lineRefs.length - 4} more` : ''})` : ''}`

export function printPlan(plan: MovePlan, applied: Applied | null, out: (s: string) => void) {
  const ok = plan.rows.filter(isOk)
  const refused = plan.rows.filter((r) => !isOk(r))
  const own = ok.filter((r) => r.kind === 'LINE')
  const balances = ok.filter((r) => r.kind === 'BALANCE')
  out('In short')
  if (!ok.length) out('  Nothing to move: no opening pieces at the process floors are waiting to go onto the Production Floor.')
  else {
    out(`  ${applied ? 'Moved' : 'To move'} onto the Production Floor: ${ok.length} ${ok.length === 1 ? 'row' : 'rows'}, ${pcs(sum(ok, (r) => r.qty))}`)
    if (own.length) out(`    ${own.length} opening ${own.length === 1 ? 'line' : 'lines'} as ${own.length === 1 ? 'its own row' : 'their own rows'} (${pcs(sum(own, (r) => r.qty))}): each can be taken back on its own later`)
    if (balances.length) out(`    ${balances.length} ${balances.length === 1 ? 'balance' : 'balances'} made of several lines or of pieces moved by "Move pieces" (${pcs(sum(balances, (r) => r.qty))}): on the floor, but those lines cannot be taken back row by row`)
    // A long list of orders is cut short here: each row below names its own.
    const some = (xs: string[]) => (xs.length > 12 ? `${xs.slice(0, 12).join(', ')} and ${xs.length - 12} more` : xs.join(', '))
    if (applied) {
      const made = applied.mos.filter((m) => m.made).map((m) => m.moNumber)
      const before = applied.mos.filter((m) => !m.made).map((m) => m.moNumber)
      out(`  Production orders: ${made.length} new for opening${made.length ? ` (${some(made)})` : ''}; ${before.length ? `${before.length} made before (${some(before)})` : 'none made before'}`)
    } else {
      const fresh = [...new Set(ok.filter((r) => r.goesTo!.way === 'NEW_OPENING_MO' || r.goesTo!.way === 'NEW_FROM_SO').map((r) => r.goesTo!.label))]
      const before = [...new Set(ok.filter((r) => r.goesTo!.way === 'EXISTING_MO' || r.goesTo!.way === 'GROW_OPENING_MO').map((r) => r.goesTo!.label.split(' (')[0]))]
      out(`  Production orders: about ${fresh.length} new for opening; ${before.length ? `${before.length} made before (${some(before)})` : 'none made before'}`)
    }
  }
  const stores = plan.notMoved.filter((x) => x.kind === 'STORE')
  const unclear = plan.notMoved.filter((x) => x.kind === 'UNCLEAR')
  const notGarments = plan.notMoved.filter((x) => x.kind === 'NOT_GARMENT')
  const notOpening = plan.notMoved.filter((x) => x.kind === 'NOT_OPENING')
  // A row refused when its turn came has its reason on it by now: it is among the refused.
  const count = refused.length + plan.notMoved.length
  out(`  Not moved: ${count}`)
  if (refused.length) out(`    ${refused.length} refused by the floor (${pcs(sum(refused, (r) => r.qty))} at the floors): the reasons are below`)
  if (unclear.length) out(`    ${unclear.length} at a floor but not plainly opening pieces (${pcs(sum(unclear, (x) => x.qty))})`)
  if (stores.length) out(`    ${stores.length} at a store or a job worker's store (${pcs(sum(stores, (x) => x.qty))}): they stay as stock there`)
  if (notGarments.length) out(`    ${notGarments.length} not garments: they stay as stock at their floor`)
  if (notOpening.length) out(`    ${notOpening.length} garments at a floor that are not opening stock: they stay as stock there`)
  if (applied) {
    const t = applied.totals
    out(`  Check: ${pcs(t.before)} of opening work in progress at the process floors before = ${pcs(t.placed)} placed + ${pcs(t.left)} left there; on the floor now ${pcs(t.onFloor)}; left at the floors after ${pcs(t.atFloorsAfter)}; a second run would move ${pcs(t.againToMove)}.`)
  } else {
    out(`  Check: ${pcs(plan.totals.atFloors)} of opening work in progress at the process floors = ${pcs(plan.totals.toMove)} to move + ${pcs(plan.totals.refusedAtFloors)} not moved there.`)
  }

  if (ok.length) {
    out('')
    out(applied ? 'Moved' : 'To move')
    const at = new Map((applied?.placed ?? []).map((p) => [p.row, p]))
    for (const r of ok) {
      out(`  ${String(r.n).padStart(3)}. ${rowWhat(r)}`)
      const p = at.get(r)
      out(`       → ${p ? `${p.moNumber} · bundle ${p.code} · ${r.goesTo!.stepName}` : r.goesTo!.label + (r.goesTo!.way === 'EXISTING_MO' || r.goesTo!.way === 'GROW_OPENING_MO' ? '' : ` · ${r.goesTo!.stepName}`)}`)
      if (r.kind === 'BALANCE') out(`       its lines (${r.lineRefs.join(', ')}) are on the floor, and cannot be taken back row by row`)
    }
  }
  if (count) {
    out('')
    out('Not moved')
    for (const r of refused) out(`  ${String(r.n).padStart(3)}. ${rowWhat(r)}: ${r.problems.join(' ')}`)
    for (const x of [...unclear, ...stores, ...notGarments, ...notOpening]) out(`  - ${leftWhat(x)}: ${x.reason}`)
  }
}

// ─── The command ─────────────────────────────────────────────────

/** The database's address and, for one not on this machine, its host, user and password: never printed. */
function hideAddress() {
  const secrets = new Set<string>()
  for (const n of ['DATABASE_URL', 'DIRECT_URL']) {
    const v = process.env[n]
    if (!v) continue
    secrets.add(v)
    try {
      const u = new URL(v)
      if (!LOCAL.includes(u.hostname)) {
        for (const s of [u.hostname, u.password, decodeURIComponent(u.password), u.username]) if (s && s.length > 2) secrets.add(s)
      }
    } catch {
      /* not a URL: hidden whole */
    }
  }
  const words = [...secrets].sort((a, b) => b.length - a.length)
  const scrub = (s: string) => words.reduce((t, w) => t.split(w).join('[hidden]'), s.replace(/postgres(ql)?:\/\/\S+/g, '[address hidden]'))
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...a: unknown[]) => boolean
    stream.write = ((chunk: unknown, ...rest: unknown[]) => write(typeof chunk === 'string' ? scrub(chunk) : chunk instanceof Uint8Array ? scrub(Buffer.from(chunk).toString('utf8')) : chunk, ...rest)) as typeof stream.write
  }
  return scrub
}

class Refused extends Error {}

function argsOf(argv: string[]) {
  const a = { apply: false, rehearse: false, user: null as string | null, entries: [] as string[] }
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]
    if (x === '--apply') a.apply = true
    else if (x === '--rehearse') a.rehearse = true
    else if (x === '--user' || x === '--entry') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Refused(`${x} needs a value after it.`)
      if (x === '--user') a.user = v.trim()
      else a.entries.push(...v.split(',').map((e) => e.trim()).filter(Boolean))
    } else throw new Refused(`"${x}" is not something this tool takes. It takes --apply or --rehearse, --user <email> and --entry <opening entry number>.`)
  }
  if (a.apply && a.rehearse) throw new Refused('Give --apply or --rehearse, not both.')
  if ((a.apply || a.rehearse) && !a.user) throw new Refused(`${a.apply ? '--apply' : '--rehearse'} needs --user <email>: the floor events, orders and stock movements are recorded as that person.`)
  return a
}

/** Only a database on this machine, unless the owner said so (APPROVED_FOR_LIVE=yes). */
function guard() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Refused('Set DATABASE_URL to the database to work on.')
  const hosts = ['DATABASE_URL', 'DIRECT_URL'].flatMap((n) => {
    const v = process.env[n]
    if (!v) return []
    try {
      return [new URL(v).hostname]
    } catch {
      return ['']
    }
  })
  if (hosts.every((h) => LOCAL.includes(h))) return
  if (process.env.APPROVED_FOR_LIVE === 'yes') {
    console.log('A database not on this machine: going on because APPROVED_FOR_LIVE=yes.')
    return
  }
  throw new Refused('Refused: the database is not on this machine. This runs on a local copy; on live only with the owner\'s "APPROVED FOR LIVE", by setting APPROVED_FOR_LIVE=yes, after a backup.')
}

const ROLLED_BACK = new Error('rolled back')
/** Set once --apply has committed a move: from then on a failure must not say "nothing changed". */
let committed = false

async function main() {
  hideAddress()
  const args = argsOf(process.argv.slice(2))
  guard()
  const out = (s: string) => console.log(s)
  let user: { id: string; name: string } | null = null
  if (args.user) {
    const u = await prisma.user.findFirst({ where: { email: { equals: args.user, mode: 'insensitive' } }, select: { id: true, name: true, status: true } })
    if (!u) throw new Refused(`There is no user with the email ${args.user}.`)
    if (u.status !== 'ACTIVE') throw new Refused(`${u.name} (${args.user}) is not an active user.`)
    user = u
  }
  if (args.entries.length) {
    const found = await prisma.openingStock.findMany({ where: { number: { in: args.entries, mode: 'insensitive' } }, select: { number: true } })
    const missing = args.entries.filter((e) => !found.some((f) => f.number.toUpperCase() === e.toUpperCase()))
    if (missing.length) throw new Refused(`No opening entry numbered ${missing.join(', ')}.`)
  }
  const opts = { entries: args.entries }
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`
  const scopeWords = args.entries.length
    ? `Only the balances holding what opening ${args.entries.length === 1 ? 'entry' : 'entries'} ${args.entries.join(', ')} brought in. Other lines in the same balances (the same item, order, size, status, brand and owner at one floor) move with them, whichever entry they are on.`
    : null

  if (!args.apply && !args.rehearse) {
    out(`Opening work in progress at the process floors — dry run on ${db}. Nothing was written.`)
    if (scopeWords) out(scopeWords)
    out('')
    printPlan(await planMove(prisma, opts), null, out)
    return
  }

  const started = Date.now()
  let applied: Applied | null = null
  try {
    applied = await runAs(user!.id, () =>
      prisma.$transaction(
        async (tx) => {
          const done = await applyMove(tx, { ...opts, userId: user!.id })
          if (args.rehearse) {
            applied = done
            throw ROLLED_BACK
          }
          return done
        },
        { timeout: 30 * 60_000, maxWait: 60_000 },
      ),
    )
  } catch (e) {
    if (e !== ROLLED_BACK) throw e
  }
  const done = applied!
  if (args.apply && done.placed.length) committed = true
  const secs = Math.round((Date.now() - started) / 1000)
  if (args.rehearse) {
    out(`Opening work in progress at the process floors — rehearsal on ${db}, as ${user!.name}: the move was made and checked in ${secs}s, then rolled back. Nothing changed.`)
  } else {
    out(`Opening work in progress at the process floors — ${done.placed.length ? 'Done' : 'Nothing to move'} on ${db}, as ${user!.name}, in ${secs}s.`)
  }
  if (scopeWords) out(scopeWords)
  out('')
  printPlan(done.plan, done, out)
  if (args.apply && done.placed.length) {
    const warning = await noteTheMove(user!.id, done)
    if (warning) console.error(warning)
  }
}

/**
 * The run's audit note, written after the move has committed. A failure here
 * changes nothing that was moved, so it is said plainly (and given back)
 * rather than thrown. `write` is for the check.
 */
export async function noteTheMove(userId: string, done: Applied, write: typeof recordAudit = recordAudit): Promise<string | null> {
  try {
    await write(userId, null, {
      module: 'inventory',
      action: 'UPDATE',
      entityType: 'OpeningToFloor',
      entityId: `move-opening-wip-to-floor ${new Date().toISOString()}`,
      after: {
        tool: 'tools/move-opening-wip-to-floor.ts',
        entries: [...new Set(done.placed.map((p) => p.row.entry.number))],
        rows: done.placed.length,
        pieces: done.totals.placed,
        mos: done.mos.map((m) => ({ moNumber: m.moNumber, made: m.made })),
        notMoved: done.plan.rows.filter((r) => !isOk(r)).length + done.plan.notMoved.length,
        totals: done.totals,
      },
    })
    return null
  } catch (e) {
    return `Moved. The audit note could not be written: ${(e as Error)?.message ?? e}`
  }
}

if (process.argv[1]?.includes('move-opening-wip-to-floor')) {
  main()
    .catch((e) => {
      if (e instanceof Refused) {
        console.error(e.message)
        process.exitCode = 2
        return
      }
      console.error(committed ? `Moved (the move is saved), then stopped: ${(e as Error)?.message ?? e}` : `Stopped, nothing changed: ${(e as Error)?.message ?? e}`)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
