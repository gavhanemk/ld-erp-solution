import { lineRequiredQty, SAMPLE_MATERIAL_SOURCE_LABEL } from '@ld-erp/shared'
import { colourGrid, lineColour, lineItem, measureMatrix, stepFacts } from './samplingFlow'
import type { Lookups, SampleRequest, SampleRound } from './types'

/**
 * Our own tech pack (owner, 15 Dec 2026: "give tech pack creation option also
 * so we can create our own tech pack and use it"): a PDF made from what the
 * sample already records — its details, pictures from its Files, construction
 * and references, colours and sizes, the measurement chart, materials and
 * trims, and the making route — and filed in its Files like an upload.
 *
 * The content is worked out here without a screen (techPackContent), so the
 * sampling checks read it; buildTechPackPdf draws it, black and white like
 * every ERP print. No imports through '@/': the checks run this file in Node.
 */

export const TECH_PACK_PREFIX = 'Tech pack '

export interface TechPackPicture {
  name: string
  /** A JPEG as a data URL, already drawn to a sensible size. */
  dataUrl: string
  width: number
  height: number
}

export interface TechPackInput {
  request: Pick<
    SampleRequest,
    'number' | 'title' | 'buyerRef' | 'buyerStyleRef' | 'season' | 'garmentCategory' | 'owner' | 'requiredAt'
  > & {
    customer: { name: string } | null
    brand: { name: string }
    style: { code: string; name: string } | null
  }
  round: Pick<SampleRound, 'revision' | 'specification' | 'materials'>
  lookups: Pick<Lookups, 'sizes' | 'items' | 'operations' | 'departments' | 'contractors' | 'jobWorkers'>
  pictures?: TechPackPicture[]
  madeBy: string
  madeOn: Date
}

export interface TechPackTable {
  title: string
  head: string[]
  /** Each column's share of the page width. */
  widths: number[]
  rows: string[][]
  foot?: string[]
  empty: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A day as it is in India: 15 Dec 2026. */
function indianDay(d: Date) {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000)
  return { day: ist.getUTCDate(), month: MONTHS[ist.getUTCMonth()], year: ist.getUTCFullYear() }
}
const longDay = (d: Date) => {
  const x = indianDay(d)
  return `${x.day} ${x.month} ${x.year}`
}
const figure = (n: number) => String(Math.round(n * 1000) / 1000)
const orDash = (s: string | null | undefined) => (s && s.trim() ? s.trim() : '—')

/** The file's name: "Tech pack SMP-2627-0009 R1 15-Dec-2026.pdf" — letters, digits and dashes only, as storage keeps names. */
export function techPackFileName(number: string, revision: number, on: Date) {
  const x = indianDay(on)
  return `${TECH_PACK_PREFIX}${number} R${revision} ${x.day}-${x.month}-${x.year}.pdf`
}

/** What changes the specification a tech pack is made from. */
const SPEC_CHANGES = new Set(['SAVE_DRAFT', 'RELEASE', 'CREATE_STYLE', 'UPDATE_STYLE', 'LINK_STYLE', 'NEW_ROUND', 'UPDATE_REQUEST'])

/** Whether the specification has changed since the last tech pack was made (none made: no). */
export function techPackOutdated(request: {
  attachments?: Array<{ fileName: string; createdAt: string }>
  events?: Array<{ action: string; createdAt: string }>
}) {
  const made = (request.attachments ?? [])
    .filter((a) => a.fileName.startsWith(TECH_PACK_PREFIX))
    .map((a) => Date.parse(a.createdAt))
  if (!made.length) return false
  const last = Math.max(...made)
  return (request.events ?? []).some((e) => SPEC_CHANGES.has(e.action) && Date.parse(e.createdAt) > last)
}

/** The tech pack's words and tables, from the request and the round's specification. */
export function techPackContent(input: TechPackInput) {
  const { request, round, lookups } = input
  const s = round.specification
  const order = lookups.sizes.map((z) => z.id)
  const size = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? id
  const grid = colourGrid(s, order)
  const matrix = measureMatrix(s, order)
  const facts: Array<[string, string]> = [
    ['Sample No', request.number],
    ['Title', request.title],
    ['Buyer', request.customer?.name ?? 'Internal development'],
    ['Brand', request.brand.name],
    ['Buyer ref', orDash(request.buyerRef)],
    ['Buyer style', orDash(request.buyerStyleRef)],
    ['Style No', request.style ? `${request.style.code} · ${request.style.name}` : 'Not made yet'],
    ['Garment', orDash(request.garmentCategory)],
    ['Season', orDash(request.season)],
    ['Round', `Round ${round.revision}${s.milestone ? ` · ${s.milestone}` : ''}`],
    ['Required by', request.requiredAt ? longDay(new Date(request.requiredAt)) : '—'],
    ['Sampling owner', orDash(request.owner)],
  ]
  const notes: Array<[string, string]> = [
    ['Construction', orDash(s.construction)],
    ['Tech pack ref', orDash(s.techPackRef)],
    ['Pattern', orDash(s.patternRef)],
    ['Notes', orDash(s.notes)],
  ]
  const shade = (it: { designNo?: string; color?: string }) =>
    [it.designNo ? `Design ${it.designNo}` : '', it.color ?? ''].filter(Boolean).join(' · ')
  const tables: TechPackTable[] = [
    {
      title: 'Colours and pieces',
      head: ['Colour', ...grid.sizeIds.map(size), 'Total'],
      widths: [3, ...grid.sizeIds.map(() => 1), 1.2],
      rows: grid.rows.map((r) => [
        r.colour || 'Colour not picked',
        ...grid.sizeIds.map((id) => (r.qty[id] ? String(r.qty[id]) : '—')),
        String(r.total),
      ]),
      foot: grid.rows.length ? ['Total', ...grid.sizeIds.map((id) => String(grid.cols[id])), String(grid.total)] : undefined,
      empty: 'No colours yet.',
    },
    {
      title: 'Measurements',
      head: ['Point', 'Tolerance', ...matrix.sizeIds.map(size)],
      widths: [3, 1.6, ...matrix.sizeIds.map(() => 1)],
      rows: matrix.points.map((p) => [
        p.name || 'Point not named',
        `± ${figure(p.tolerance)} ${p.unit}`,
        ...matrix.sizeIds.map((id) => (id in p.targets ? figure(p.targets[id]) : '—')),
      ]),
      empty: 'No measurements yet.',
    },
    {
      title: 'Materials and trims',
      head: ['Part', 'Material', 'Colour', 'Qty / pc', 'Wastage', 'Required', 'Source'],
      widths: [1.4, 3.6, 1.4, 1, 1, 1.4, 1.6],
      rows: s.materials.map((l) => {
        const it = lineItem(l, round, lookups.items)
        const shown = it.code ? `${it.name} (${it.code})` : it.name
        const extra = shade(it)
        return [
          orDash(l.component),
          extra ? `${shown} · ${extra}` : shown,
          lineColour(l.colour),
          l.qtyPerPiece ? figure(Number(l.qtyPerPiece)) : '—',
          l.wastagePct ? `${figure(Number(l.wastagePct))}%` : '—',
          `${figure(lineRequiredQty(l, s))} ${it.uom}`.trim(),
          SAMPLE_MATERIAL_SOURCE_LABEL[l.source] ?? l.source,
        ]
      }),
      empty: 'No materials yet.',
    },
    {
      title: 'Making route',
      head: ['#', 'Step', 'Process', 'Done at', 'Instructions'],
      widths: [0.5, 1.8, 1.8, 2.8, 3.6],
      rows: s.route.map((step, i) => {
        const f = stepFacts(step, lookups)
        return [
          String(i + 1),
          step.name || 'Step not named',
          f.process || '—',
          f.process ? `${f.doneAt} · ${f.who}` : '—',
          f.instructions || '—',
        ]
      }),
      empty: 'No steps yet.',
    },
  ]
  return { title: 'TECH PACK', facts, notes, tables }
}

/**
 * The tech pack as a PDF (A4, black and white), drawn with jsPDF, loaded only
 * when one is made so no page carries it otherwise.
 */
export async function buildTechPackPdf(input: TechPackInput): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf')
  const c = techPackContent(input)
  // Not compressed: a tech pack is a few pages, and its words stay searchable.
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: false })
  const M = 12
  const W = 210 - 2 * M
  const BOTTOM = 284
  let y = M
  const ensure = (h: number) => {
    if (y + h <= BOTTOM) return false
    doc.addPage()
    y = M
    return true
  }
  const heading = (text: string) => {
    ensure(10)
    y += 3
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(text.toUpperCase(), M, y + 3.5)
    y += 5
    doc.setLineWidth(0.3)
    doc.line(M, y, M + W, y)
    y += 2
  }

  // Title block.
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.text(c.title, M, y + 7)
  doc.setFontSize(11)
  doc.text(input.request.number, M + W, y + 3, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text(`Made ${longDay(input.madeOn)} by ${input.madeBy}`, M + W, y + 8, { align: 'right' })
  y += 11
  doc.setLineWidth(0.6)
  doc.line(M, y, M + W, y)
  y += 4

  // The sample's details, two to a row.
  doc.setFontSize(8.5)
  const half = W / 2
  for (let i = 0; i < c.facts.length; i += 2) {
    ensure(5)
    for (const [k, [label, value]] of c.facts.slice(i, i + 2).entries()) {
      const x = M + k * half
      doc.setFont('helvetica', 'bold')
      doc.text(label, x, y + 3)
      doc.setFont('helvetica', 'normal')
      doc.text(doc.splitTextToSize(value, half - 32)[0] ?? '', x + 30, y + 3)
    }
    y += 5
  }

  // Sketches and photos from the sample's Files, up to four, two to a row.
  const pictures = (input.pictures ?? []).slice(0, 4)
  if (pictures.length) {
    heading('Sketches and photos')
    const boxW = (W - 6) / 2
    const boxH = 72
    for (let i = 0; i < pictures.length; i += 2) {
      ensure(boxH + 6)
      for (const [k, p] of pictures.slice(i, i + 2).entries()) {
        const x = M + k * (boxW + 6)
        const scale = Math.min(boxW / p.width, boxH / p.height)
        const w = p.width * scale
        const h = p.height * scale
        doc.addImage(p.dataUrl, 'JPEG', x + (boxW - w) / 2, y + (boxH - h) / 2, w, h)
        doc.setLineWidth(0.2)
        doc.rect(x, y, boxW, boxH)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(7.5)
        doc.text(doc.splitTextToSize(p.name, boxW)[0] ?? '', x, y + boxH + 3.5)
      }
      y += boxH + 6
    }
  }

  // Construction and references.
  heading('Construction and references')
  doc.setFontSize(8.5)
  for (const [label, value] of c.notes) {
    const lines = doc.splitTextToSize(value, W - 32) as string[]
    ensure(lines.length * 4 + 1.5)
    doc.setFont('helvetica', 'bold')
    doc.text(label, M, y + 3)
    doc.setFont('helvetica', 'normal')
    doc.text(lines, M + 30, y + 3)
    y += lines.length * 4 + 1.5
  }

  // The four tables, each header repeated on a new page.
  for (const t of c.tables) {
    heading(t.title)
    const total = t.widths.reduce((a, b) => a + b, 0)
    const widths = t.widths.map((w) => (w / total) * W)
    const drawRow = (cells: string[], bold: boolean) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal')
      doc.setFontSize(8)
      const wrapped = cells.map((cell, i) => doc.splitTextToSize(cell, widths[i] - 2) as string[])
      const h = Math.max(...wrapped.map((l) => l.length)) * 3.6 + 2
      const broke = ensure(h)
      let x = M
      wrapped.forEach((lines, i) => {
        doc.text(lines, x + 1, y + 3.6)
        x += widths[i]
      })
      y += h
      doc.setLineWidth(bold ? 0.3 : 0.1)
      doc.line(M, y, M + W, y)
      return broke
    }
    if (!t.rows.length) {
      ensure(6)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.text(t.empty, M, y + 3.5)
      y += 6
      continue
    }
    drawRow(t.head, true)
    for (const row of t.rows) if (drawRow(row, false)) drawRow(t.head, true)
    if (t.foot) drawRow(t.foot, true)
  }

  // Each page says where it came from.
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.text(
      `Made in LD ERP from ${input.request.number} round ${input.round.revision} on ${longDay(input.madeOn)} by ${input.madeBy} · page ${i} of ${pages}`,
      M,
      292
    )
  }
  return doc.output('arraybuffer')
}
