'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, money, longDate, shortDate, INK, type SheetColumn } from '@/components/print/StoreSheet'
import type { DocRow } from '@/components/print/doc'

/** A row of the BOM Register's Costing summary tab: one BOM and its figures per piece. */
interface BomCosting {
  sr: number
  bom: string
  styleCode: string
  styleName: string
  brand: string
  colours: string
  version: string
  status: 'APPROVED' | 'DRAFT' | 'OBSOLETE'
  baseSize: string
  materials: number
  materialPc: number
  labourPc: number
  overheadPc: number
  costPc: number
  sellingPrice: number | null
  /** A fraction: 0.3 is 30%. */
  marginPct: number | null
  approvedBy: string
  approvedOn: string | null
  note: string
}

/** A row of its Materials tab: one material of one BOM. */
interface MaterialLine {
  bom: string
  line?: number
  itemCode?: string
  item: string
  category?: string
  whose?: string
  unit?: string
  qtyPerPc?: number | null
  rate?: number | null
  amount?: number | null
}

interface Run<T> {
  rows: T[]
  appliedFilters: Array<{ label: string; value: string }>
  truncated: boolean
}

const STATUS_WORD = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Obsolete' } as const
const m2 = (n: number | null | undefined) => (n == null ? '—' : money(n))
const pct = (f: number | null | undefined) => (f == null ? '—' : `${(f * 100).toFixed(1)}%`)
const q4 = (n: number | null | undefined) => (n == null ? '' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }))

/**
 * The BOM Register on paper (14 Dec 2026, the owner: "a proper structured
 * table, the style no., and against each style its costing per piece — not
 * the process detail … one single table, style-wise costing"): under the
 * letterhead, one ruled table, style after style — each with its materials
 * (item, unit, quantity per piece, rate, amount) and its costing under them.
 *
 * Black and white, every cell ruled, one figure to a cell. The rows are the
 * BOM Register report's own (Reports → Production), so the paper, the
 * report and the workbook never disagree.
 */
export default function BomRegisterPrintPage() {
  // Reading the address needs a boundary to wait inside, as the other printed sheets have.
  return (
    <Suspense fallback={<p style={{ padding: 48, color: INK }}>Opening the BOM Register…</p>}>
      <BomRegisterPrint />
    </Suspense>
  )
}

function BomRegisterPrint() {
  const search = useSearchParams()
  const [summary, setSummary] = useState<Run<BomCosting> | null>(null)
  const [lines, setLines] = useState<MaterialLine[] | null>(null)
  const [company, setCompany] = useState<Record<string, string | null> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const qs = new URLSearchParams(search.toString())
  qs.delete('section')
  qs.delete('print')
  const query = qs.toString()

  useEffect(() => {
    Promise.all([
      api.get<{ data: Run<BomCosting> }>(`/reports/bom-register/run?section=summary${query ? `&${query}` : ''}`),
      api.get<{ data: Run<MaterialLine> }>(`/reports/bom-register/run?section=materials${query ? `&${query}` : ''}`),
      api.get<{ data: Record<string, string | null> }>('/masters/company'),
    ])
      .then(([s, l, c]) => {
        setSummary(s.data)
        setLines(l.data.rows)
        setCompany(c.data)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the BOM Register.'))
  }, [query])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!summary || !lines || !company) return <p style={{ padding: 48, color: INK }}>Opening the BOM Register…</p>

  const boms = summary.rows
  const filters = summary.appliedFilters.length ? summary.appliedFilters.map((f) => `${f.label}: ${f.value}`).join('   ·   ') : 'In use and drafts — every style'

  /*
   * One table, grouped by style (14 Dec 2026, the owner: "one single table,
   * style-wise costing"): each BOM opens with a shaded row naming the style,
   * then its materials, then its costing — material total, labour, overhead,
   * cost per piece, price and margin. Its Sr., Style No., Colour and Ver. run
   * down beside all of them, so every row of a style reads as that style's.
   */
  const columns: SheetColumn[] = [
    { key: 'sr', head: 'Sr.', width: '4%', align: 'center' },
    { key: 'style', head: 'Style No.', width: '11%' },
    { key: 'colour', head: 'Colour', width: '9%' },
    { key: 'ver', head: 'Ver.', width: '6%', align: 'center' },
    { key: 'code', head: 'Item Code', width: '11%' },
    { key: 'item', head: 'Item / Cost', width: '27%' },
    { key: 'unit', head: 'Unit', width: '5%', align: 'center' },
    { key: 'qty', head: 'Qty / Pc', width: '8%', align: 'right' },
    { key: 'rate', head: 'Rate (₹)', width: '8%', align: 'right' },
    { key: 'amount', head: 'Amount / Pc (₹)', width: '11%', align: 'right' },
  ]
  const LEFT = ['sr', 'style', 'colour', 'ver']
  const blank = { code: '', unit: '', qty: '', rate: '' }
  const rows: DocRow[] = []
  for (const b of boms) {
    const mine = lines.filter((l) => l.bom === b.bom && l.itemCode)
    const costing: Array<[string, React.ReactNode, boolean]> = [
      ['Material total', money(b.materialPc), false],
      ['Labour', money(b.labourPc), false],
      ['Overhead', money(b.overheadPc), false],
      ['COST PER PIECE', `₹ ${money(b.costPc)}`, true],
      ['Selling price (before GST)', b.sellingPrice == null ? 'Not priced' : money(b.sellingPrice), false],
      ['Margin', pct(b.marginPct), false],
    ]
    const height = 1 + mine.length + costing.length
    // The style's own row: its name and where the BOM stands, across the item columns.
    rows.push({
      key: `${b.bom}-head`,
      // Ruled above like a total, so each style starts as its own block; not shaded, as the cells beside run down the block.
      total: true,
      muted: b.status === 'OBSOLETE',
      spans: Object.fromEntries(LEFT.map((k) => [k, height])),
      colSpans: { code: 6 },
      cells: {
        sr: <strong>{b.sr}</strong>,
        style: <strong>{b.styleCode}</strong>,
        colour: <strong>{b.colours}</strong>,
        ver: <strong>{b.version.replace(/^v/, '')}</strong>,
        code: (
          <>
            <strong>{b.styleName}</strong>
            <span>
              {'   ·   '}
              {STATUS_WORD[b.status]}
              {b.baseSize ? `   ·   Base size ${b.baseSize}` : ''}
              {b.approvedOn ? `   ·   Approved ${shortDate(b.approvedOn)}${b.approvedBy ? `, ${b.approvedBy}` : ''}` : ''}
            </span>
          </>
        ),
      },
    })
    mine.forEach((l, i) =>
      rows.push({
        key: `${b.bom}-${i}`,
        covered: LEFT,
        cells: {
          code: l.itemCode ?? '',
          item: `${l.item}${l.whose === 'Customer’s' ? ' (customer’s)' : ''}`,
          unit: l.unit ?? '',
          qty: q4(l.qtyPerPc),
          rate: l.whose === 'Customer’s' ? '—' : m2(l.rate),
          amount: l.whose === 'Customer’s' ? '—' : m2(l.amount),
        },
      }),
    )
    for (const [label, value, strong] of costing)
      rows.push({
        key: `${b.bom}-${label}`,
        covered: LEFT,
        total: label === 'Material total' || strong,
        shade: strong,
        cells: { ...blank, item: label, amount: value },
      })
  }

  return (
    <StoreSheet
      company={company}
      title="BOM Register"
      number={`${boms.length} BOM${boms.length === 1 ? '' : 's'}`}
      dateLabel="As on"
      date={longDate(new Date().toISOString()) ?? ''}
      backHref="/masters/bom"
      backLabel="Bill of Materials"
      bands={[{ label: 'Filters', body: filters }]}
      columns={columns}
      rows={rows}
      after={
        <div style={{ marginTop: '10px' }}>
          <Note title="About these figures">
            Every figure is per piece of the style&rsquo;s own garment; nothing is added up across styles. Rates are the BOM&rsquo;s own, set when it was
            costed. Labour and overhead are each one figure for the piece, as costed on the BOM. A customer&rsquo;s material on job work is at no cost to us.
            {summary.truncated ? ' This register holds the first 10,000 lines only: narrow the filters for the rest.' : ''}
          </Note>
        </div>
      }
      signatures={[
        { role: 'Prepared by', who: null },
        { role: 'Checked by', who: null },
        { role: 'Approved by', who: null },
      ]}
      footerNote="BOM Register — internal costing. Not a tax document."
    />
  )
}
