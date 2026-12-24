import { lineRequiredQty, perPieceAverage, SAMPLE_MATERIAL_SOURCE_LABEL } from '@ld-erp/shared'
import { colourGrid, IN_HOUSE_LABEL, lineColour, lineItem, measureMatrix, stepFacts } from './samplingFlow'
import { howToOf } from './measurePoints'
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
  lookups: Pick<Lookups, 'sizes' | 'items' | 'operations' | 'departments' | 'contractors' | 'jobWorkers'> &
    // How to measure each point, from Masters → Measurement Parameters (15 Dec 2026).
    Partial<Pick<Lookups, 'measurementPoints'>>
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
export function indianDay(d: Date) {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000)
  return { day: ist.getUTCDate(), month: MONTHS[ist.getUTCMonth()], year: ist.getUTCFullYear() }
}
export const longDay = (d: Date) => {
  const x = indianDay(d)
  return `${x.day} ${x.month} ${x.year}`
}
export const figure = (n: number) => String(Math.round(n * 1000) / 1000)
const orDash = (s: string | null | undefined) => (s && s.trim() ? s.trim() : '—')

/**
 * What a tech pack says, in six characters: the same sample and
 * specification give the same ones, whoever makes it and whenever. Carried in
 * its file name, so the Files box can tell when the sample has moved on.
 */
export function techPackFingerprint(input: Pick<TechPackInput, 'request' | 'round' | 'lookups'>) {
  const { facts, notes, tables } = techPackContent({ ...input, madeBy: '', madeOn: new Date(0) })
  const text = JSON.stringify({ facts, notes, tables })
  // FNV-1a: small, steady, and the same in every browser.
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).toUpperCase().padStart(8, '0').slice(0, 6)
}

/** The file's name: "Tech pack SMP-2627-0009 R1 15-Dec-2026 3F9A2C.pdf", ending with what it was made from. */
export function techPackFileName(number: string, revision: number, on: Date, fingerprint: string) {
  const x = indianDay(on)
  return `${TECH_PACK_PREFIX}${number} R${revision} ${x.day}-${x.month}-${x.year} ${fingerprint}.pdf`
}

/** One of ours, and what it was made from: a file named so by hand is not. */
const OURS = /^Tech pack \S+ R\d+ \d{1,2}-[A-Z][a-z]{2}-\d{4} ([0-9A-F]{6})\.pdf$/

/** Whether the newest tech pack made here says something other than the sample says now (none made: no). */
export function techPackOutdated(files: Array<{ fileName: string; createdAt: string }>, fingerprint: string) {
  const newest = files
    .map((f) => ({ match: OURS.exec(f.fileName), at: Date.parse(f.createdAt) }))
    .filter((f) => f.match)
    .sort((a, b) => b.at - a.at)[0]
  return newest ? newest.match![1] !== fingerprint : false
}

/** Stand-ins for what the PDF's font cannot print; anything else it cannot is a "?". */
const STAND_INS: Record<string, string> = {
  '₹': 'Rs',
  '″': '"',
  '′': "'",
  '→': '->',
  '←': '<-',
  '≤': '<=',
  '≥': '>=',
  '✓': 'Yes',
  '✔': 'Yes',
  ' ': ' ',
}
/** The characters the PDF's own font prints beyond Latin-1 (Windows-1252's extra ones). */
const EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ')
/**
 * Words as the PDF's font can print them. One character it cannot (₹, a
 * Hindi word) would otherwise turn its whole line to gibberish.
 */
export function pdfText(s: string) {
  let out = ''
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0
    if (ch in STAND_INS) out += STAND_INS[ch]
    else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || ch === '\n' || EXTRA.has(ch)) out += ch
    else out += '?'
  }
  return out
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
    ['Buyer', request.customer?.name ?? IN_HOUSE_LABEL],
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
      rows: matrix.points.map((p) => {
        // How to measure it, under its name, when the master says.
        const how = p.name ? howToOf(p.name, lookups.measurementPoints ?? []) : null
        return [
          p.name ? (how ? `${p.name}\n${how}` : p.name) : 'Point not named',
          `± ${figure(p.tolerance)} ${p.unit}`,
          ...matrix.sizeIds.map((id) => (id in p.targets ? figure(p.targets[id]) : '—')),
        ]
      }),
      empty: 'No measurements yet.',
    },
    {
      title: 'Materials and trims',
      // Avg / pc: what one piece uses, wastage included (LD-559).
      head: ['Part', 'Material', 'Colour', 'Avg / pc', 'Required', 'Source'],
      widths: [1.4, 3.8, 1.4, 1.2, 1.4, 1.6],
      rows: s.materials.map((l) => {
        const it = lineItem(l, round, lookups.items)
        const shown = it.code ? `${it.name} (${it.code})` : it.name
        const extra = shade(it)
        return [
          orDash(l.component),
          extra ? `${shown} · ${extra}` : shown,
          lineColour(l.colour),
          l.qtyPerPiece ? String(perPieceAverage(Number(l.qtyPerPiece), Number(l.wastagePct))) : '—',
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
 * The tech pack as a PDF (A4, black and white), drawn with jsPDF and its
 * table plug-in, loaded only when one is made so no page carries them
 * otherwise. Tables repeat their headings on every page they run onto and
 * wrap long cells; every word goes through pdfText first.
 */
export async function buildTechPackPdf(input: TechPackInput): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf')
  const { default: autoTable } = await import('jspdf-autotable')
  const c = techPackContent(input)
  // Not compressed: a tech pack is a few pages, and its words stay searchable.
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: false })
  const M = 12
  const W = 210 - 2 * M
  const BOTTOM = 280
  let y = M
  const after = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const base = {
    theme: 'plain' as const,
    margin: { left: M, right: M, top: M, bottom: 297 - BOTTOM },
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.2, textColor: 0, lineColor: 0, overflow: 'linebreak' as const },
  }
  // A heading never sits alone at a page's foot: it needs room for itself and a row.
  const heading = (text: string) => {
    if (y + 18 > BOTTOM) {
      doc.addPage()
      y = M
    }
    y += 3
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(pdfText(text.toUpperCase()), M, y + 3.5)
    y += 5
    doc.setLineWidth(0.3)
    doc.line(M, y, M + W, y)
    y += 1.5
  }

  // Title block.
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.text(c.title, M, y + 7)
  doc.setFontSize(11)
  doc.text(pdfText(input.request.number), M + W, y + 3, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text(pdfText(`Made ${longDay(input.madeOn)} by ${input.madeBy}`), M + W, y + 8, { align: 'right' })
  y += 11
  doc.setLineWidth(0.6)
  doc.line(M, y, M + W, y)
  y += 2

  // The sample's details, two to a row; long ones wrap.
  const pairs: string[][] = []
  for (let i = 0; i < c.facts.length; i += 2) {
    const [a, b] = [c.facts[i], c.facts[i + 1]]
    pairs.push([a[0], a[1], b?.[0] ?? '', b?.[1] ?? ''].map(pdfText))
  }
  autoTable(doc, {
    ...base,
    startY: y,
    body: pairs,
    styles: { ...base.styles, fontSize: 8.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 28 },
      1: { cellWidth: W / 2 - 28 },
      2: { fontStyle: 'bold', cellWidth: 28 },
      3: { cellWidth: W / 2 - 28 },
    },
  })
  y = after() + 1

  // Sketches and photos from the sample's Files, up to four, two to a row.
  const pictures = (input.pictures ?? []).slice(0, 4)
  if (pictures.length) {
    heading('Sketches and photos')
    const boxW = (W - 6) / 2
    const boxH = 72
    for (let i = 0; i < pictures.length; i += 2) {
      if (y + boxH + 6 > BOTTOM) {
        doc.addPage()
        y = M
      }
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
        doc.text(doc.splitTextToSize(pdfText(p.name), boxW)[0] ?? '', x, y + boxH + 3.5)
      }
      y += boxH + 6
    }
  }

  // Construction and references; a long note wraps and runs on to the next page.
  heading('Construction and references')
  autoTable(doc, {
    ...base,
    startY: y,
    body: c.notes.map(([label, value]) => [pdfText(label), pdfText(value)]),
    styles: { ...base.styles, fontSize: 8.5 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 28 }, 1: { cellWidth: W - 28 } },
  })
  y = after() + 1

  // The four tables.
  for (const t of c.tables) {
    heading(t.title)
    if (!t.rows.length) {
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.text(pdfText(t.empty), M, y + 3.5)
      y += 6
      continue
    }
    const total = t.widths.reduce((a, b) => a + b, 0)
    autoTable(doc, {
      ...base,
      theme: 'grid',
      startY: y,
      head: [t.head.map(pdfText)],
      body: t.rows.map((r) => r.map(pdfText)),
      foot: t.foot ? [t.foot.map(pdfText)] : undefined,
      showHead: 'everyPage',
      showFoot: 'lastPage',
      styles: { ...base.styles, lineWidth: 0.1, fillColor: false },
      headStyles: { fontStyle: 'bold', fillColor: false, textColor: 0, lineWidth: 0.1 },
      footStyles: { fontStyle: 'bold', fillColor: false, textColor: 0, lineWidth: 0.1 },
      columnStyles: Object.fromEntries(t.widths.map((w, i) => [i, { cellWidth: (w / total) * W }])),
    })
    y = after() + 1
  }

  // Each page says where it came from.
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.text(
      pdfText(`Made in LD ERP from ${input.request.number} round ${input.round.revision} on ${longDay(input.madeOn)} by ${input.madeBy} · page ${i} of ${pages}`),
      M,
      290
    )
  }
  return doc.output('arraybuffer')
}
