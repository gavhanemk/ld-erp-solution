import ExcelJS from 'exceljs'

/**
 * The Style Costing register as a workbook, laid out as the owner's own
 * sample ("Master Style Costing - Sample Export.xlsx", 14 Dec 2026: "create
 * exact same report"): a title and a line of what it covers; six coloured
 * column groups over the column headings; one row per MO with its formulas;
 * a Grand Total whose cells follow the AutoFilter (SUBTOTAL); and how the
 * figures are worked out. Every style the filters leave on the one sheet
 * (the owner: "all styles on one sheet").
 */

type Kind = 'int' | 'text' | 'wrap' | 'bold' | 'date' | 'status' | 'mtr' | 'money' | 'moneyBold' | 'signed' | 'pct' | 'helper'
interface Col {
  key: string
  head: string
  width: number
  kind: Kind
  /** The column group it sits under (GROUPS); none for the hidden helpers. */
  group?: number
}

const GROUPS = [
  { label: 'Production Record', fill: 'DFE5ED' },
  { label: 'Order & Production', fill: 'DBE6F4' },
  { label: 'Material Issue & Consumption', fill: 'D9ECE9' },
  { label: 'Actual Cost Break-up', fill: 'E0ECDB' },
  { label: 'Wastage, Damage, Rejection & Shortage', fill: 'F3E1DC' },
  { label: 'Totals & Variance', fill: 'DCDCEC' },
]

/** The sample's columns, A to AM, in its order, widths and kinds. */
export const REGISTER_COLUMNS: Col[] = [
  { key: 'sr', head: 'Sr.', width: 5, kind: 'int', group: 0 },
  { key: 'styleCode', head: 'Style Code', width: 11, kind: 'text', group: 0 },
  { key: 'styleName', head: 'Style Name', width: 30, kind: 'wrap', group: 0 },
  { key: 'customer', head: 'Customer Name', width: 24, kind: 'wrap', group: 0 },
  { key: 'soNumber', head: 'SO No.', width: 13, kind: 'text', group: 0 },
  { key: 'moNumber', head: 'MO No.', width: 13, kind: 'bold', group: 0 },
  { key: 'date', head: 'Production Date', width: 12, kind: 'date', group: 0 },
  { key: 'colours', head: 'Colour', width: 11, kind: 'text', group: 0 },
  { key: 'bomVersion', head: 'BOM Ver.', width: 8, kind: 'text', group: 0 },
  { key: 'status', head: 'Status', width: 13, kind: 'status', group: 0 },
  { key: 'orderQty', head: 'Order Qty', width: 9, kind: 'int', group: 1 },
  { key: 'producedQty', head: 'Produced Qty', width: 9, kind: 'int', group: 1 },
  { key: 'pendingQty', head: 'Pending Qty', width: 9, kind: 'int', group: 1 },
  { key: 'fabricIssuedMtr', head: 'Fabric Issued (Mtr)', width: 10, kind: 'mtr', group: 2 },
  { key: 'fabricConsumedMtr', head: 'Fabric Consumed (Mtr)', width: 11, kind: 'mtr', group: 2 },
  { key: 'materialIssued', head: 'Material Issued ₹', width: 13, kind: 'money', group: 2 },
  { key: 'materialConsumed', head: 'Material Consumed ₹', width: 13, kind: 'money', group: 2 },
  { key: 'fabric', head: 'Fabric Cost ₹', width: 13, kind: 'money', group: 3 },
  { key: 'trims', head: 'Trims Cost ₹', width: 11, kind: 'money', group: 3 },
  { key: 'accessories', head: 'Accessories Cost ₹', width: 11, kind: 'money', group: 3 },
  { key: 'labour', head: 'Labour Cost ₹', width: 12, kind: 'money', group: 3 },
  { key: 'jobWork', head: 'Job Work Cost ₹', width: 11, kind: 'money', group: 3 },
  { key: 'overhead', head: 'Overhead Cost ₹', width: 11, kind: 'money', group: 3 },
  { key: 'wastageMtr', head: 'Wastage Qty (Mtr)', width: 9, kind: 'mtr', group: 4 },
  { key: 'wastageCost', head: 'Wastage Cost ₹', width: 10, kind: 'money', group: 4 },
  { key: 'damagedQty', head: 'Damaged Qty', width: 8, kind: 'int', group: 4 },
  { key: 'damagedCost', head: 'Damaged Cost ₹', width: 10, kind: 'money', group: 4 },
  { key: 'rejectedQty', head: 'Rejected Qty', width: 8, kind: 'int', group: 4 },
  { key: 'rejectedCost', head: 'Rejected Cost ₹', width: 10, kind: 'money', group: 4 },
  { key: 'shortageMtr', head: 'Shortage Qty (Mtr)', width: 9, kind: 'mtr', group: 4 },
  { key: 'shortageCost', head: 'Shortage Cost ₹', width: 10, kind: 'money', group: 4 },
  { key: 'estimate', head: 'Total Est. Cost ₹', width: 14, kind: 'money', group: 5 },
  { key: 'actual', head: 'Total Actual Cost ₹', width: 14, kind: 'moneyBold', group: 5 },
  { key: 'costPerPc', head: 'Cost per Pc ₹', width: 10, kind: 'money', group: 5 },
  { key: 'variance', head: 'Cost Variance ₹', width: 12, kind: 'signed', group: 5 },
  { key: 'variancePct', head: 'Variance %', width: 9, kind: 'pct', group: 5 },
  // Hidden: what the Grand Total's cost per piece and variance % are worked out from.
  { key: 'closedActual', head: 'Closed Actual ₹', width: 13, kind: 'helper' },
  { key: 'closedProduced', head: 'Closed Produced', width: 13, kind: 'helper' },
  { key: 'closedEst', head: 'Closed Est. ₹', width: 13, kind: 'helper' },
]

/** The sample's notes on the column headings. */
const NOTES: Record<string, string> = {
  wastageMtr: 'Fabric metres lost at cutting. Wastage Cost = these metres at the fabric’s issue rate.',
  damagedCost: 'Damaged pcs x the MO’s actual cost per cut pc.',
  rejectedCost: 'Rejected pcs x the MO’s actual cost per cut pc.',
  shortageMtr: 'Fabric metres short on the rolls laid. Shortage Cost = these metres at the fabric’s issue rate.',
  estimate: 'The BOM cost of the MO’s own BOM version for the Order Qty: material by the BOM’s quantities size by size at its rates, with its labour and overhead.',
}

/** How the figures are worked out, under the table. */
const HOW = [
  'Total Est. Cost = the MO’s own BOM version for the Order Qty (material by the BOM’s quantities size by size, at its rates; its labour and overhead).  Total Actual Cost = Fabric + Trims + Accessories + Labour + Job Work + Overhead.',
  'Cost per Pc and Cost Variance (Actual - Est.) are shown for closed MOs (Completed / Short-Closed) only. Open MOs show cost booked to date.',
  'Grand Total: Cost per Pc, Cost Variance and Variance % use closed MOs only. All Grand Total cells follow the AutoFilter (SUBTOTAL).',
  'Wastage / Shortage Qty = fabric metres from cutting, valued at the fabric’s issue rate. Damaged / Rejected Cost = pcs x the MO’s actual cost per cut pc.',
  'Material Consumed + Wastage Cost + Shortage Cost = Fabric + Trims + Accessories Cost. Material Issued is before returns from the floor. Accessories = packing material.  Red variance = over BOM, green = under BOM.',
  'Labour = pieces done at each step of the production floor x its rate (the BOM’s, for pieces made, where the floor recorded none). Job Work = the job workers’ bills, else the charges booked on returns. Overhead = the BOM’s overhead x pieces made.',
]

/** An MO's status, as a pill: its ground and its ink. */
const STATUS_LOOK: Record<string, { fill: string; ink: string }> = {
  Completed: { fill: 'E1F0E6', ink: '1B5F33' },
  'Short-Closed': { fill: 'FBEFD9', ink: '764700' },
  'In Production': { fill: 'E1ECF9', ink: '1A5394' },
  Released: { fill: 'ECE8F5', ink: '523782' },
  Planned: { fill: 'ECEFF3', ink: '444E5C' },
}

const INDIAN = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00'
const SIGNED = '+#,##0.00;-#,##0.00;0.00'
const SIGNED_PCT = '+0.0%;-0.0%;0.0%'
const RULE = 'FFC3CCD7'
const NAVY = 'FF1F3A5F'
const argb = (hex: string) => `FF${hex}`
const font = (o: { bold?: boolean; size?: number; color?: string } = {}): Partial<ExcelJS.Font> => ({
  name: 'Arial',
  size: o.size ?? 9,
  bold: o.bold || undefined,
  ...(o.color ? { color: { argb: argb(o.color) } } : {}),
})
const solid = (hex: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) } })
const thin: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: RULE } }
const ruled: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 2026-12-14 → 14-Dec-2026. */
export const dmy = (day: string) => {
  const [y, m, d] = day.split('-')
  return `${d}-${MONTHS[Number(m) - 1]}-${y}`
}
/** Today as the day reads in India. */
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)

const num = (v: unknown) => (v == null || v === '' ? 0 : Number(v))
const letter = (i: number) => {
  let n = i + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}
const L = Object.fromEntries(REGISTER_COLUMNS.map((c, i) => [c.key, letter(i)])) as Record<string, string>

export interface CostingWorkbookInput {
  rows: Array<Record<string, unknown>>
  params: Record<string, string | undefined>
  company: { name: string } | null
  runBy: string
}

export async function buildStyleCostingWorkbook({ rows, params, company, runBy }: CostingWorkbookInput): Promise<{ buffer: Buffer; stem?: string }> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'LD ERP'
  wb.created = new Date()
  const ws = wb.addWorksheet('Style Costing', {
    views: [{ state: 'frozen', xSplit: 6, ySplit: 5, topLeftCell: 'G6', zoomScale: 90 }],
    pageSetup: { orientation: 'landscape', paperSize: 8 as unknown as ExcelJS.PaperSize /* A3: not in ExcelJS's list */, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '4:5' },
  })
  ws.columns = REGISTER_COLUMNS.map((c) => ({ key: c.key, width: c.width, hidden: c.kind === 'helper' }))
  const lastShown = letter(REGISTER_COLUMNS.findIndex((c) => c.kind === 'helper') - 1)

  // 1–2. The title, and what the sheet covers.
  ws.getCell('A1').value = `${(company?.name ?? 'LD Cotton Mills').toUpperCase()}  ·  Master Style-wise Production Costing Report`
  ws.getCell('A1').font = font({ bold: true, size: 14, color: '1F3A5F' })
  const styles = [...new Map(rows.map((r) => [String(r.styleId), r])).values()]
  const days = rows.map((r) => String(r.day)).sort()
  const from = params.from || days[0]
  const to = params.to || todayIst()
  const parts: string[] = []
  if (styles.length === 1) {
    const s = styles[0]
    parts.push(`Style: ${s.styleCode} — ${s.styleName}`)
    if (s.activeBom) parts.push(`Active BOM: ${s.activeBom}`)
  } else {
    parts.push(`Styles: ${styles.length}${styles.length && styles.length <= 6 ? ` (${styles.map((s) => s.styleCode).join(', ')})` : ''}`)
  }
  if (params.colour) parts.push(`Colour: ${params.colour}`)
  if (params.customer) parts.push(`Customer: ${rows.find((r) => r.customerId === params.customer)?.customer ?? 'one customer'}`)
  if (params.so) parts.push(`SO No.: ${params.so}`)
  if (params.mo) parts.push(`MO No.: ${params.mo}`)
  parts.push(`Period: ${from ? `${dmy(from)} to ${dmy(to)}` : `up to ${dmy(to)}`}`)
  parts.push(`Printed: ${dmy(todayIst())} · ${runBy}`)
  ws.getCell('A2').value = parts.join('   |   ')
  ws.getCell('A2').font = font({ size: 10, color: '3E4856' })

  // 4. The column groups, each over its columns.
  const groupRow = ws.getRow(4)
  groupRow.height = 20
  GROUPS.forEach((g, gi) => {
    const cols = REGISTER_COLUMNS.map((c, i) => ({ c, i })).filter((x) => x.c.group === gi)
    const a = letter(cols[0].i)
    const b = letter(cols[cols.length - 1].i)
    for (const { i } of cols) {
      const cell = groupRow.getCell(i + 1)
      cell.fill = solid(g.fill)
      cell.border = ruled
    }
    ws.mergeCells(`${a}4:${b}4`)
    const cell = ws.getCell(`${a}4`)
    cell.value = g.label
    cell.font = font({ bold: true, size: 10, color: '1B2A3C' })
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
  })

  // 5. The column headings.
  const headRow = ws.getRow(5)
  headRow.height = 40
  REGISTER_COLUMNS.forEach((c, i) => {
    const cell = headRow.getCell(i + 1)
    cell.value = c.head
    if (c.kind === 'helper') {
      cell.font = font({ bold: true, color: '56606E' })
      return
    }
    const left = ['text', 'wrap', 'bold', 'date', 'status'].includes(c.kind)
    cell.font = font({ bold: true, color: '1B2A3C' })
    cell.fill = solid(GROUPS[c.group ?? 0].fill)
    cell.alignment = { horizontal: left ? 'left' : 'right', vertical: 'bottom', wrapText: true }
    cell.border = { ...ruled, bottom: { style: 'medium', color: { argb: NAVY } } }
    if (NOTES[c.key]) cell.note = NOTES[c.key]
  })

  // 6… One row per MO.
  const first = 6
  rows.forEach((r, n) => {
    const at = first + n
    const row = ws.getRow(at)
    row.height = 18
    const zebra = n % 2 === 1
    const closed = r.status === 'Completed' || r.status === 'Short-Closed'
    const isClosed = `OR(${L.status}${at}="Completed",${L.status}${at}="Short-Closed")`
    const produced = num(r.producedQty)
    const estimate = num(r.estimate)
    const actual = num(r.actual)
    REGISTER_COLUMNS.forEach((c, i) => {
      const cell = row.getCell(i + 1)
      const v = r[c.key]
      switch (c.key) {
        case 'soNumber':
          cell.value = (v as string) || '—'
          break
        case 'date':
          cell.value = new Date(`${String(r.day)}T00:00:00Z`)
          break
        case 'pendingQty':
          cell.value = { formula: `MAX(${L.orderQty}${at}-${L.producedQty}${at},0)`, result: num(v) }
          break
        case 'actual':
          cell.value = { formula: `SUM(${L.fabric}${at}:${L.overhead}${at})`, result: actual }
          break
        case 'costPerPc':
          cell.value = { formula: `IF(AND(${isClosed},${L.producedQty}${at}>0),${L.actual}${at}/${L.producedQty}${at},"")`, result: closed && produced > 0 ? actual / produced : '' }
          break
        case 'variance':
          cell.value = { formula: `IF(${isClosed},${L.actual}${at}-${L.estimate}${at},"")`, result: closed ? actual - estimate : '' }
          break
        case 'variancePct':
          cell.value = { formula: `IF(AND(${isClosed},${L.estimate}${at}>0),${L.variance}${at}/${L.estimate}${at},"")`, result: closed && estimate > 0 ? (actual - estimate) / estimate : '' }
          break
        case 'closedActual':
          cell.value = { formula: `IF(${isClosed},${L.actual}${at},0)`, result: closed ? actual : 0 }
          break
        case 'closedProduced':
          cell.value = { formula: `IF(${isClosed},${L.producedQty}${at},0)`, result: closed ? produced : 0 }
          break
        case 'closedEst':
          cell.value = { formula: `IF(${isClosed},${L.estimate}${at},0)`, result: closed ? estimate : 0 }
          break
        default:
          cell.value = ['int', 'mtr', 'money', 'moneyBold', 'signed', 'pct'].includes(c.kind) ? num(v) : v == null ? '' : String(v)
      }
      if (c.kind === 'helper') return
      cell.border = ruled
      if (c.kind === 'status') {
        const look = STATUS_LOOK[String(v)] ?? STATUS_LOOK.Planned
        cell.fill = solid(look.fill)
        cell.font = font({ bold: true, color: look.ink })
        cell.alignment = { vertical: 'middle' }
        return
      }
      if (zebra) cell.fill = solid('F7F9FB')
      cell.font = font({ bold: c.kind === 'bold' || c.kind === 'moneyBold' })
      const right = ['int', 'mtr', 'money', 'moneyBold', 'signed', 'pct'].includes(c.kind)
      cell.alignment = { horizontal: right ? 'right' : undefined, vertical: 'middle', wrapText: c.kind === 'wrap' || undefined }
      cell.numFmt =
        c.kind === 'int' ? '#,##0' : c.kind === 'mtr' ? '#,##0.00' : c.kind === 'money' || c.kind === 'moneyBold' ? INDIAN : c.kind === 'signed' ? SIGNED : c.kind === 'pct' ? SIGNED_PCT : c.kind === 'date' ? 'dd-mmm-yyyy' : '@'
    })
  })

  const end = first + rows.length - 1
  let next = first + rows.length
  if (rows.length) {
    // The Grand Total: every cell follows the AutoFilter.
    const at = next
    const row = ws.getRow(at)
    const sub = (key: string) => `SUBTOTAL(109,${L[key]}${first}:${L[key]}${end})`
    const sum = (key: string) => rows.reduce((t, r) => t + num(r[key]), 0)
    const closedRows = rows.filter((r) => r.status === 'Completed' || r.status === 'Short-Closed')
    const cActual = closedRows.reduce((t, r) => t + num(r.actual), 0)
    const cProduced = closedRows.reduce((t, r) => t + num(r.producedQty), 0)
    const cEst = closedRows.reduce((t, r) => t + num(r.estimate), 0)
    REGISTER_COLUMNS.forEach((c, i) => {
      const cell = row.getCell(i + 1)
      if (c.key === 'styleCode') cell.value = 'Grand Total'
      else if (c.key === 'styleName') cell.value = { formula: `SUBTOTAL(103,${L.moNumber}${first}:${L.moNumber}${end})&" records"`, result: `${rows.length} records` }
      else if (c.key === 'costPerPc') cell.value = { formula: `IF(${sub('closedProduced')}>0,${sub('closedActual')}/${sub('closedProduced')},"")`, result: cProduced > 0 ? cActual / cProduced : '' }
      else if (c.key === 'variance') cell.value = { formula: sub('variance'), result: cActual - cEst }
      else if (c.key === 'variancePct') cell.value = { formula: `IF(${sub('closedEst')}>0,${sub('variance')}/${sub('closedEst')},"")`, result: cEst > 0 ? (cActual - cEst) / cEst : '' }
      else if (c.key === 'closedActual') cell.value = { formula: sub('closedActual'), result: cActual }
      else if (c.key === 'closedProduced') cell.value = { formula: sub('closedProduced'), result: cProduced }
      else if (c.key === 'closedEst') cell.value = { formula: sub('closedEst'), result: cEst }
      else if (i >= REGISTER_COLUMNS.findIndex((x) => x.key === 'orderQty') && c.kind !== 'helper') cell.value = { formula: sub(c.key), result: sum(c.key) }
      if (c.kind === 'helper') return
      cell.font = font({ bold: true, color: '1B2A3C' })
      cell.fill = solid('E3E9F1')
      cell.border = { left: thin, right: thin, top: { style: 'medium', color: { argb: NAVY } }, bottom: { style: 'medium', color: { argb: NAVY } } }
      const right = ['int', 'mtr', 'money', 'moneyBold', 'signed', 'pct'].includes(c.kind)
      if (right) {
        cell.alignment = { horizontal: 'right' }
        cell.numFmt = c.kind === 'int' ? '#,##0' : c.kind === 'mtr' ? '#,##0.00' : c.kind === 'signed' ? SIGNED : c.kind === 'pct' ? SIGNED_PCT : INDIAN
      }
    })
    next = at + 1

    // Red over the BOM, green under.
    for (const key of ['variance', 'variancePct']) {
      ws.addConditionalFormatting({
        ref: `${L[key]}${first}:${L[key]}${at}`,
        rules: [
          { type: 'cellIs', operator: 'greaterThan', formulae: ['0.004'], priority: 1, style: { font: { color: { argb: 'FFA3261A' } } } },
          { type: 'cellIs', operator: 'lessThan', formulae: ['-0.004'], priority: 2, style: { font: { color: { argb: 'FF1B6B35' } } } },
        ],
      })
    }
    ws.autoFilter = `A5:${lastShown}${end}`
  } else {
    ws.getCell(`A${first}`).value = 'No MO matches these filters.'
    ws.getCell(`A${first}`).font = font({ color: '3E4856' })
    next = first + 1
  }

  // How the figures are worked out.
  let at = next + 1
  ws.getCell(`A${at}`).value = 'How figures are calculated'
  ws.getCell(`A${at}`).font = font({ bold: true, color: '1F3A5F' })
  for (const line of HOW) {
    at += 1
    ws.getCell(`A${at}`).value = line
    ws.getCell(`A${at}`).font = font({ color: '3E4856' })
  }
  ws.pageSetup.printArea = `A1:${lastShown}${at}`
  // One style: the file is named after it.
  const stem = styles.length === 1 ? `style-costing-${String(styles[0].styleCode).replace(/[^A-Za-z0-9_-]+/g, '-')}` : undefined
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), stem }
}
