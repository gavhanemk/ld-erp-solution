'use client'

import { Fragment, Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, money, longDate, shortDate, INK, type SheetColumn } from '@/components/print/StoreSheet'
import { DocTable, Eyebrow, type DocRow } from '@/components/print/doc'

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
 * The BOM Register on paper (14 Dec 2026, the owner: "page 1 not looking
 * professional … a proper structured table, the style no., and against each
 * style its costing per piece — not the process detail"):
 *
 *   - under the letterhead, straight away, one table of every BOM's costing
 *     per piece — style no., colour, version, material, labour, overhead,
 *     cost, price and margin;
 *   - then each BOM's materials in a ruled table — item, unit, quantity per
 *     piece, rate, amount — with its costing totalled under them.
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

  // Page 1: every BOM's costing per piece, one ruled row each.
  const columns: SheetColumn[] = [
    { key: 'sr', head: 'Sr.', width: '4%', align: 'center' },
    { key: 'style', head: 'Style No.', width: '10%' },
    { key: 'name', head: 'Style Name', width: '19%' },
    { key: 'colour', head: 'Colour', width: '10%' },
    { key: 'ver', head: 'Ver.', width: '4%', align: 'center' },
    { key: 'status', head: 'Status', width: '8%' },
    { key: 'material', head: 'Material', width: '8%', align: 'right' },
    { key: 'labour', head: 'Labour', width: '7%', align: 'right' },
    { key: 'overhead', head: 'Overhead', width: '8.5%', align: 'right' },
    { key: 'cost', head: 'Cost / Pc', width: '8%', align: 'right' },
    { key: 'price', head: 'Price', width: '7%', align: 'right' },
    { key: 'margin', head: 'Margin', width: '6.5%', align: 'right' },
  ]
  const rows: DocRow[] = boms.map((b) => ({
    key: b.bom,
    muted: b.status === 'OBSOLETE',
    cells: {
      sr: b.sr,
      style: b.styleCode,
      name: b.styleName,
      colour: b.colours,
      ver: b.version.replace(/^v/, ''),
      status: STATUS_WORD[b.status],
      material: money(b.materialPc),
      labour: money(b.labourPc),
      overhead: money(b.overheadPc),
      cost: <strong>{money(b.costPc)}</strong>,
      price: m2(b.sellingPrice),
      margin: pct(b.marginPct),
    },
  }))

  // Then each BOM: its materials, ruled, and its costing totalled under them.
  const matColumns = [
    { key: 'sr', head: 'Sr.', weight: 4, align: 'center' as const },
    { key: 'code', head: 'Item Code', weight: 12 },
    { key: 'item', head: 'Item', weight: 34 },
    { key: 'unit', head: 'Unit', weight: 6, align: 'center' as const },
    { key: 'qty', head: 'Qty / Pc', weight: 11, align: 'right' as const },
    { key: 'rate', head: 'Rate (₹)', weight: 11, align: 'right' as const },
    { key: 'amount', head: 'Amount / Pc (₹)', weight: 13, align: 'right' as const },
  ]
  const blank = { sr: '', code: '', unit: '', qty: '', rate: '' }
  const totalRow = (key: string, label: string, value: React.ReactNode, strong = false): DocRow => ({
    key,
    total: strong,
    cells: { ...blank, item: strong ? <strong>{label}</strong> : label, amount: strong ? <strong>{value}</strong> : value },
  })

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
        <>
          {boms.map((b) => {
            const mine = lines.filter((l) => l.bom === b.bom && l.itemCode)
            const bomRows: DocRow[] = mine.map((l, i) => ({
              key: `${b.bom}-${i}`,
              cells: {
                sr: l.line ?? i + 1,
                code: l.itemCode ?? '',
                item: `${l.item}${l.whose === 'Customer’s' ? ' (customer’s)' : ''}`,
                unit: l.unit ?? '',
                qty: q4(l.qtyPerPc),
                rate: l.whose === 'Customer’s' ? '—' : m2(l.rate),
                amount: l.whose === 'Customer’s' ? '—' : m2(l.amount),
              },
            }))
            bomRows.push(
              totalRow(`${b.bom}-m`, 'Material total', money(b.materialPc), true),
              totalRow(`${b.bom}-l`, 'Labour', money(b.labourPc)),
              totalRow(`${b.bom}-o`, 'Overhead', money(b.overheadPc)),
              totalRow(`${b.bom}-c`, 'COST PER PIECE', `₹ ${money(b.costPc)}`, true),
              totalRow(`${b.bom}-p`, 'Selling price (before GST)', b.sellingPrice == null ? 'Not priced' : money(b.sellingPrice)),
              totalRow(`${b.bom}-g`, 'Margin', pct(b.marginPct)),
            )
            return (
              <Fragment key={b.bom}>
                {/* A short BOM keeps its heading and table on one page; a long one runs on, heading kept with its first rows. */}
                <div style={{ marginTop: '12px', breakInside: mine.length <= 18 ? 'avoid-page' : 'auto' }}>
                  <div style={{ breakAfter: 'avoid-page' }}>
                    <Eyebrow>
                      {b.sr}. {b.styleCode} — {b.styleName}
                    </Eyebrow>
                    <div style={{ fontSize: '9px', marginTop: '1px' }}>
                      Colour: <strong>{b.colours}</strong>   ·   Version: <strong>{b.version}</strong>   ·   Status: <strong>{STATUS_WORD[b.status]}</strong>
                      {b.baseSize ? <>   ·   Base size: <strong>{b.baseSize}</strong></> : null}
                      {b.approvedOn ? <>   ·   Approved: <strong>{shortDate(b.approvedOn)}{b.approvedBy ? `, ${b.approvedBy}` : ''}</strong></> : null}
                    </div>
                  </div>
                  <div style={{ marginTop: '3px' }}>
                    <DocTable columns={matColumns} rows={bomRows} fontSize={8.5} />
                  </div>
                  {b.note && <div style={{ fontSize: '8.5px', marginTop: '2px' }}>Note: {b.note}</div>}
                </div>
              </Fragment>
            )
          })}
          <div style={{ marginTop: '12px' }}>
            <Note title="About these figures">
              Every figure is per piece of the BOM&rsquo;s own garment; nothing is added up across BOMs. Rates are the BOM&rsquo;s own, set when it was costed.
              Labour and overhead are each one figure for the piece, as costed on the BOM. A customer&rsquo;s material on job work is at no cost to us.
              {summary.truncated ? ' This register holds the first 10,000 lines only: narrow the filters for the rest.' : ''}
            </Note>
          </div>
        </>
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
