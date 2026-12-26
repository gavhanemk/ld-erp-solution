import {
  ARTWORK_TECHNIQUE_LABEL,
  SAMPLE_COLOUR_RESULT_LABEL,
  SAMPLE_MATERIAL_SOURCE_LABEL,
  SKETCH_VIEW_LABEL,
  TECH_PACK_LABELS,
  TECH_PACK_SECTIONS,
  TECH_PACK_SECTION_LABEL,
  normaliseSpec,
  constructionFilled,
  perPieceAverage,
  type SampleColourResult,
  type TechPackContent,
  type TechPackSection,
} from '@ld-erp/shared'
import { howToOf } from './measurePoints'
import { measureMatrix } from './samplingFlow'
import { figure, indianDay, longDay, pdfText, type TechPackInput, type TechPackPicture, type TechPackTable } from './techPack'
import { buyerComments, colourwayGrid, coverFacts, type TechPackColour, type TechPackMaterialRow } from './techPackForm'
import type { SampleRound } from './types'

/**
 * The tech pack's PDF (owner, 15 Dec 2026): one section a page, in the
 * industry's order. The pages are worked out here without a screen, so the
 * checks hold them to their word; buildTechPackFormPdf only draws them. No
 * imports through '@/': the checks run this file in Node.
 */

export interface TechPackPagesInput {
  request: TechPackInput['request']
  /** The latest round: the tech pack is made on it, and its measurements are printed. */
  round: Pick<SampleRound, 'revision' | 'specification'>
  lookups: TechPackInput['lookups']
  content: TechPackContent
  colours: TechPackColour[]
  materials: TechPackMaterialRow[]
  /** Each sketch's picture by its key, and each artwork row's by `art:<key>`; null when it is no longer in Files. */
  pictures: Record<string, TechPackPicture | null>
  /** What the style says for the care label and price ticket (stage 2). */
  style?: { composition?: string | null; mrp?: number | string | null } | null
  care?: { words: string[]; symbols: string[] }
  /** Every round, for the buyer's comments on the revisions page. */
  rounds?: Array<Pick<SampleRound, 'id' | 'revision' | 'specification'> & { decision?: unknown }>
}
export interface TechPackPagePicture {
  picture: TechPackPicture | null
  caption: string
  notes: string[]
}
export interface TechPackPage {
  section: TechPackSection
  title: string
  /** Label and value pairs, two to a row. */
  facts?: Array<[string, string]>
  /** Longer words under a label, one to a row. */
  notes?: Array<[string, string]>
  pictures?: TechPackPagePicture[]
  /** Wash-care symbols drawn in a row under the facts (their keys). */
  symbols?: string[]
  tables: TechPackTable[]
}

const NONE = 'None yet.'
const dash = (s: string | null | undefined) => (s && s.trim() ? s.trim() : '—')
const gone = 'Picture no longer in Files'

/** The pages the PDF prints: every stage-one section that is ticked in, in order. */
export function techPackPages(input: TechPackPagesInput): TechPackPage[] {
  const { content, colours, materials, lookups, round } = input
  const spec = normaliseSpec(round.specification)
  const sizeOrder = lookups.sizes.map((z) => z.id)
  const sizeCode = (id: string) => lookups.sizes.find((z) => z.id === id)?.code ?? id
  const item = (id: string) => lookups.items.find((i) => i.id === id)
  const sketch = (key: string | null): TechPackPagePicture | null => {
    const s = key ? content.sketches.find((x) => x.key === key) : null
    if (!s) return null
    const picture = input.pictures[s.key] ?? null
    return { picture, caption: picture ? `${SKETCH_VIEW_LABEL[s.view]}${s.title ? ` — ${s.title}` : ''}` : gone, notes: [] }
  }
  const pages: Record<TechPackSection, () => TechPackPage> = {
    cover: () => ({
      section: 'cover',
      title: TECH_PACK_SECTION_LABEL.cover,
      facts: [
        ...coverFacts(input.request, round, colours),
        ['Made by', dash(content.cover.madeBy)],
      ],
      notes: content.cover.description.trim() ? [['Description', content.cover.description.trim()]] : [],
      pictures: [sketch(content.cover.frontSketch), sketch(content.cover.backSketch)].filter((p): p is TechPackPagePicture => !!p),
      tables: [],
    }),
    sketches: () => ({
      section: 'sketches',
      title: TECH_PACK_SECTION_LABEL.sketches,
      pictures: content.sketches.map((s) => {
        const picture = input.pictures[s.key] ?? null
        return {
          picture,
          caption: picture ? `${SKETCH_VIEW_LABEL[s.view]}${s.title ? ` — ${s.title}` : ''}` : gone,
          notes: s.callouts.filter((c) => c.trim()).map((c, i) => `${i + 1}. ${c.trim()}`),
        }
      }),
      tables: content.sketches.length ? [] : [{ title: 'Sketches', head: [], widths: [], rows: [], empty: NONE }],
    }),
    construction: () => ({
      section: 'construction',
      title: TECH_PACK_SECTION_LABEL.construction,
      // The specification's construction table and notes (16 Dec 2026).
      notes: [
        ...(spec.construction.trim() ? ([['Construction notes', spec.construction.trim()]] as Array<[string, string]>) : []),
        ...(spec.notes.trim() ? ([['Notes', spec.notes.trim()]] as Array<[string, string]>) : []),
      ],
      tables: [
        {
          title: 'Seams and finishes',
          head: ['Area', 'Seam / stitch', 'Stitches per inch', 'Finish', 'Notes'],
          widths: [1.6, 2, 1.2, 2.4, 2.4],
          rows: spec.constructionRows
            .filter(constructionFilled)
            .map((c) => [dash(c.area), dash(c.seam), c.spi ? String(c.spi) : '—', dash(c.finish), dash(c.notes)]),
          empty: NONE,
        },
      ],
    }),
    materials: () => ({
      section: 'materials',
      title: TECH_PACK_SECTION_LABEL.materials,
      tables: [
        {
          title: 'Materials and trims',
          // Avg / pc: what one piece uses, wastage included (LD-559).
          head: ['Round', 'Part', 'Material', 'Colour', 'Avg / pc', 'Source', 'Supplier / article', 'Placement'],
          widths: [0.7, 1.3, 2.4, 1.1, 1.2, 1.1, 1.5, 1.6],
          rows: materials.map((r) => {
            const it = item(r.line.itemId)
            const note = content.materials.find((m) => m.lineId === r.line.id)
            const shade = [it?.color, it?.designNo].filter(Boolean).join(' · ')
            const name = it ? `${it.name}${it.code ? ` (${it.code})` : ''}${shade ? ` · ${shade}` : ''}` : 'Material not found'
            return [
              String(r.revision),
              dash(r.line.component),
              name,
              r.colour ?? 'All colours',
              r.line.qtyPerPiece ? `${perPieceAverage(Number(r.line.qtyPerPiece), Number(r.line.wastagePct))} ${it?.uom?.symbol ?? ''}`.trim() : '—',
              SAMPLE_MATERIAL_SOURCE_LABEL[r.line.source] ?? r.line.source,
              dash(note?.supplierRef),
              dash(note?.placement),
            ]
          }),
          empty: NONE,
        },
      ],
    }),
    colourways: () => {
      const grid = colourwayGrid(content, materials, colours, lookups.items)
      const sizeIds = [...new Set(colours.flatMap((c) => c.sizes.filter((z) => z.qty > 0).map((z) => z.sizeId)))].sort(
        (a, b) => sizeOrder.indexOf(a) - sizeOrder.indexOf(b)
      )
      return {
        section: 'colourways',
        title: TECH_PACK_SECTION_LABEL.colourways,
        tables: [
          {
            title: 'Colourways',
            head: ['Part', ...colours.map((c) => c.colour)],
            widths: [2, ...colours.map(() => 2)],
            rows: colours.length ? grid.map((g) => [g.component, ...colours.map((c) => dash(g.cells[c.key]?.text))]) : [],
            empty: NONE,
          },
          {
            title: 'Colours and pieces',
            head: ['Colour', 'Round', ...sizeIds.map(sizeCode), 'Total'],
            widths: [2, 0.8, ...sizeIds.map(() => 1), 1],
            rows: colours.map((c) => {
              const qty = (id: string) => c.sizes.find((z) => z.sizeId === id)?.qty ?? 0
              return [c.colour, String(c.revision), ...sizeIds.map((id) => (qty(id) ? String(qty(id)) : '—')), String(c.sizes.reduce((t, z) => t + z.qty, 0))]
            }),
            empty: NONE,
          },
        ],
      }
    },
    measurements: () => {
      const matrix = measureMatrix(spec, sizeOrder)
      const points = lookups.measurementPoints ?? []
      return {
        section: 'measurements',
        title: TECH_PACK_SECTION_LABEL.measurements,
        tables: [
          {
            title: 'Measurements',
            head: ['Point', 'Tolerance', ...matrix.sizeIds.map(sizeCode)],
            widths: [3, 1.6, ...matrix.sizeIds.map(() => 1)],
            rows: matrix.points.map((p) => {
              const how = p.name ? howToOf(p.name, points) : null
              return [
                p.name ? (how ? `${p.name}\n${how}` : p.name) : 'Point not named',
                `± ${figure(p.tolerance)} ${p.unit}`,
                ...matrix.sizeIds.map((id) => (id in p.targets ? figure(p.targets[id]) : '—')),
              ]
            }),
            empty: NONE,
          },
        ],
      }
    },
    artwork: () => {
      const size = (w: number | null, h: number | null) => (w == null && h == null ? '—' : `${w == null ? '—' : figure(w)} × ${h == null ? '—' : figure(h)} cm`)
      return {
        section: 'artwork',
        title: TECH_PACK_SECTION_LABEL.artwork,
        tables: [
          {
            title: 'Artwork',
            head: ['#', 'Placement', 'Technique', 'Size', 'Colours', 'Notes'],
            widths: [0.4, 1.8, 1.3, 1.3, 1.8, 2.4],
            rows: content.artwork.map((a, i) => [
              String(i + 1),
              dash(a.placement),
              ARTWORK_TECHNIQUE_LABEL[a.technique] ?? a.technique,
              size(a.widthCm, a.heightCm),
              dash(a.colours),
              dash(a.notes),
            ]),
            empty: NONE,
          },
        ],
        pictures: content.artwork
          .map((a, i) => ({ a, i }))
          .filter(({ a }) => a.attachmentId)
          .map(({ a, i }) => {
            const picture = input.pictures[`art:${a.key}`] ?? null
            return { picture, caption: picture ? `${i + 1}. ${dash(a.placement)}` : gone, notes: [] }
          }),
      }
    },
    labels: () => {
      const l = content.labels
      const mrp = input.style?.mrp
      const sizeIds = [...new Set(colours.flatMap((c) => c.sizes.filter((z) => z.qty > 0).map((z) => z.sizeId)))].sort(
        (a, b) => sizeOrder.indexOf(a) - sizeOrder.indexOf(b)
      )
      const anyRatio = sizeIds.some((id) => l.ratio[id])
      return {
        section: 'labels',
        title: TECH_PACK_SECTION_LABEL.labels,
        facts: [
          ['Wash care', dash(input.care?.words.join(', '))],
          ['Composition', dash(input.style?.composition)],
          ['Country of origin', dash(l.countryOfOrigin)],
          ['MRP', mrp != null && mrp !== '' && Number(mrp) ? `Rs ${figure(Number(mrp))}` : '—'],
        ],
        symbols: input.care?.symbols ?? [],
        notes: [
          ['Folding', dash(l.folding)],
          ['Polybag', dash(l.polybag)],
          ['Pieces per polybag', l.piecesPerPolybag ? String(l.piecesPerPolybag) : '—'],
          ['Carton marking', dash(l.cartonMarking)],
        ],
        tables: [
          {
            title: 'Labels',
            head: ['Label', 'Placement', 'Notes'],
            widths: [1.4, 3, 3.6],
            rows: TECH_PACK_LABELS.map(([key, label]) => [label, dash(l[key].placement), dash(l[key].notes)]),
            empty: NONE,
          },
          {
            title: 'Size ratio in a carton',
            head: ['Size', ...sizeIds.map(sizeCode)],
            widths: [2, ...sizeIds.map(() => 1)],
            rows: anyRatio ? [['Pieces per carton', ...sizeIds.map((id) => (l.ratio[id] ? String(l.ratio[id]) : '—'))]] : [],
            empty: NONE,
          },
        ],
      }
    },
    revisions: () => ({
      section: 'revisions',
      title: TECH_PACK_SECTION_LABEL.revisions,
      tables: [
        {
          title: 'Versions',
          head: ['Version', 'Date', 'Round', 'What changed', 'By'],
          widths: [0.9, 1.4, 0.8, 4.6, 1.6],
          rows: content.log.map((line) => [
            `v${line.version}`,
            /^\d{4}-\d{2}-\d{2}$/.test(line.date) ? longDay(new Date(`${line.date}T00:00:00.000Z`)) : dash(line.date),
            String(line.revision),
            dash(line.changed),
            dash(line.by),
          ]),
          empty: NONE,
        },
        {
          title: 'Buyer’s comments',
          head: ['Round', 'Colour', 'Result', 'Comments'],
          widths: [0.8, 1.4, 1.6, 5],
          rows: buyerComments(input.rounds ?? []).map((c) => [
            String(c.revision),
            c.colour,
            SAMPLE_COLOUR_RESULT_LABEL[c.result as SampleColourResult] ?? c.result,
            c.comments,
          ]),
          empty: 'No comments from the buyer yet.',
        },
      ],
    }),
    quality: () => {
      const q = content.quality
      return {
        section: 'quality',
        title: TECH_PACK_SECTION_LABEL.quality,
        facts: [
          ['Shrinkage allowed', q.shrinkagePct != null ? `${figure(q.shrinkagePct)}%` : '—'],
          ['Colour fastness', q.colourFastness.trim() ? `Grade ${q.colourFastness.trim()}` : '—'],
          ['AQL level', dash(q.aql)],
        ],
        notes: [
          ['Other tests', dash(q.otherTests)],
          ['Notes', dash(q.notes)],
        ],
        tables: [],
      }
    },
  }
  return TECH_PACK_SECTIONS.filter((s) => content.include[s] !== false).map((s) => pages[s]())
}

/** What was read from the specification as printed, kept with the version. */
export function techPackPrinted(input: TechPackPagesInput): Record<string, unknown> {
  return {
    colours: input.colours.map((c) => ({ colour: c.colour, revision: c.revision, sizes: c.sizes })),
    materials: input.materials.map((r) => ({
      revision: r.revision,
      lineId: r.line.id ?? null,
      component: r.line.component,
      itemId: r.line.itemId,
      colour: r.colour,
      qtyPerPiece: r.line.qtyPerPiece,
      wastagePct: r.line.wastagePct,
      source: r.line.source,
    })),
    measurements: normaliseSpec(input.round.specification).measurements,
    // Printed from the specification since 16 Dec 2026.
    construction: normaliseSpec(input.round.specification).constructionRows.filter(constructionFilled),
  }
}

/** "Tech pack SMP-2627-0009 R2 v3 15-Dec-2026.pdf". */
export function techPackVersionFileName(number: string, revision: number, version: number, on: Date): string {
  const x = indianDay(on)
  return `Tech pack ${number} R${revision} v${version} ${x.day}-${x.month}-${x.year}.pdf`
}

export interface TechPackPdfHead {
  company: string
  address: string
  sampleNo: string
  styleNo: string
  revision: number
  /** Null on a preview of the draft. */
  version: number | null
  madeOn: Date
  /** The company's logo, drawn in the browser; none when there is none or it could not be read. */
  logo?: TechPackPicture | null
  /** Each wash-care symbol as a picture, by its key, drawn in the browser. */
  washSymbols?: Record<string, TechPackPicture>
}

/**
 * Draws the pages on A4, each section from a new page. Every page carries the
 * company, "TECH PACK", the style, sample, round, version and date at its
 * head and "page x of y" at its foot; a table that runs on repeats its
 * headings; pictures two to a row with their notes under them.
 */
export async function buildTechPackFormPdf(pages: TechPackPage[], head: TechPackPdfHead): Promise<ArrayBuffer> {
  const { jsPDF } = await import('jspdf')
  const { default: autoTable } = await import('jspdf-autotable')
  // Not compressed: a tech pack is a few pages, and its words stay searchable.
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: false })
  const M = 12
  const W = 210 - 2 * M
  const TOP = 34
  const BOTTOM = 280
  let y = TOP
  const after = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY
  const base = {
    theme: 'plain' as const,
    margin: { left: M, right: M, top: TOP, bottom: 297 - BOTTOM },
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 1.2, textColor: 0, lineColor: 0, overflow: 'linebreak' as const },
  }
  const room = (need: number) => {
    if (y + need > BOTTOM) {
      doc.addPage()
      y = TOP
    }
  }
  const subheading = (text: string) => {
    room(16)
    y += 2
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.text(pdfText(text), M, y + 3.5)
    y += 5.5
  }

  pages.forEach((page, n) => {
    if (n > 0) doc.addPage()
    y = TOP
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(15)
    doc.text(pdfText(`${n + 1}. ${page.title}`), M, y + 5)
    y += 8
    doc.setLineWidth(0.4)
    doc.line(M, y, M + W, y)
    y += 2

    if (page.facts?.length) {
      const pairs: string[][] = []
      for (let i = 0; i < page.facts.length; i += 2) {
        const [a, b] = [page.facts[i], page.facts[i + 1]]
        pairs.push([a[0], a[1], b?.[0] ?? '', b?.[1] ?? ''].map(pdfText))
      }
      autoTable(doc, {
        ...base,
        startY: y,
        body: pairs,
        columnStyles: {
          0: { fontStyle: 'bold', cellWidth: 30 },
          1: { cellWidth: W / 2 - 30 },
          2: { fontStyle: 'bold', cellWidth: 30 },
          3: { cellWidth: W / 2 - 30 },
        },
      })
      y = after() + 2
    }
    // The care label's symbols in a row, as the label prints them; one not drawn is left out.
    const symbols = (page.symbols ?? []).map((s) => head.washSymbols?.[s]).filter((p): p is TechPackPicture => !!p)
    if (symbols.length) {
      room(14)
      symbols.forEach((p, i) => doc.addImage(p.dataUrl, 'PNG', M + i * 12, y, 10, 10))
      y += 13
    }
    if (page.notes?.length) {
      autoTable(doc, {
        ...base,
        startY: y,
        body: page.notes.map(([label, value]) => [pdfText(label), pdfText(value)]),
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 30 }, 1: { cellWidth: W - 30 } },
      })
      y = after() + 2
    }
    if (page.pictures?.length) {
      const boxW = (W - 6) / 2
      const boxH = page.section === 'cover' ? 95 : 80
      const LINE = 3.6
      // Every line of a caption and its notes, wrapped to the box: nothing is cut off (review, 15 Dec 2026).
      const wrapped = (p: TechPackPagePicture) => {
        doc.setFontSize(8)
        doc.setFont('helvetica', 'bold')
        const caption = doc.splitTextToSize(pdfText(p.caption), boxW) as string[]
        doc.setFont('helvetica', 'normal')
        const notes = p.notes.flatMap((n) => doc.splitTextToSize(pdfText(n), boxW) as string[])
        return { caption, notes }
      }
      for (let i = 0; i < page.pictures.length; i += 2) {
        const pair = page.pictures.slice(i, i + 2)
        const lines = pair.map(wrapped)
        const under = Math.max(...lines.map((l) => l.caption.length + l.notes.length)) * LINE
        room(boxH + 4 + under)
        for (const [k, p] of pair.entries()) {
          const x = M + k * (boxW + 6)
          doc.setLineWidth(0.2)
          doc.rect(x, y, boxW, boxH)
          if (p.picture) {
            const scale = Math.min(boxW / p.picture.width, boxH / p.picture.height)
            const w = p.picture.width * scale
            const h = p.picture.height * scale
            doc.addImage(p.picture.dataUrl, 'JPEG', x + (boxW - w) / 2, y + (boxH - h) / 2, w, h)
          }
          const { caption, notes } = lines[k]
          doc.setFontSize(8)
          doc.setFont('helvetica', 'bold')
          caption.forEach((line, j) => doc.text(line, x, y + boxH + 4 + j * LINE))
          doc.setFont('helvetica', 'normal')
          notes.forEach((line, j) => doc.text(line, x, y + boxH + 4 + (caption.length + j) * LINE))
        }
        y += boxH + 4 + under + 3
      }
    }
    for (const t of page.tables) {
      if (t.title && (page.tables.length > 1 || page.notes?.length)) subheading(t.title)
      if (!t.rows.length) {
        room(8)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8.5)
        doc.text(pdfText(t.empty), M, y + 3.5)
        y += 7
        continue
      }
      const total = t.widths.reduce((a, b) => a + b, 0)
      autoTable(doc, {
        ...base,
        theme: 'grid',
        startY: y,
        head: [t.head.map(pdfText)],
        body: t.rows.map((r) => r.map(pdfText)),
        showHead: 'everyPage',
        styles: { ...base.styles, fontSize: 8, lineWidth: 0.1, fillColor: false },
        headStyles: { fontStyle: 'bold', fillColor: false, textColor: 0, lineWidth: 0.1 },
        columnStyles: Object.fromEntries(t.widths.map((w, i) => [i, { cellWidth: (w / total) * W }])),
      })
      y = after() + 3
    }
  })

  // Every page's head and foot, once the pages are all there.
  const count = doc.getNumberOfPages()
  const x = indianDay(head.madeOn)
  const line2 = `Style ${head.styleNo} · ${head.sampleNo} · Round ${head.revision} · ${head.version ? `v${head.version}` : 'Draft'} · ${x.day} ${x.month} ${x.year}`
  // The logo, 11 mm high at most, before the company's name; none when there is none.
  const logo = head.logo ?? null
  const logoW = logo ? Math.min(30, (logo.width / logo.height) * 11) : 0
  const logoH = logo ? (logoW / logo.width) * logo.height : 0
  const nameX = M + (logo ? logoW + 3 : 0)
  for (let i = 1; i <= count; i++) {
    doc.setPage(i)
    if (logo) doc.addImage(logo.dataUrl, 'PNG', M, M - 1, logoW, logoH)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.text(pdfText(head.company), nameX, M + 4)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.text(doc.splitTextToSize(pdfText(head.address), W / 2)[0] ?? '', nameX, M + 8.5)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(16)
    doc.text('TECH PACK', M + W, M + 5, { align: 'right' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.text(pdfText(line2), M + W, M + 10.5, { align: 'right' })
    doc.setLineWidth(0.6)
    doc.line(M, M + 13, M + W, M + 13)
    doc.setFontSize(7.5)
    doc.text(pdfText(`${head.sampleNo} · tech pack ${head.version ? `v${head.version}` : 'draft'} · page ${i} of ${count}`), M, 290)
  }
  return doc.output('arraybuffer')
}
