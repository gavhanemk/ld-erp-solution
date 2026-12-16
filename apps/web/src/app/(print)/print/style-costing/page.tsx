'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, longDate, INK, type SheetColumn } from '@/components/print/StoreSheet'
import type { DocRow } from '@/components/print/doc'
import { STYLE_COSTING_DETAIL_NOTES, STYLE_COSTING_NOTES, styleCostingRollup } from '@ld-erp/shared'
import { REGISTER_GROUPS, dmy, dmyOf, registerTotal, stylePeriod, type CostingRegister, type RegisterFigures } from '@/lib/styleCosting'

const int = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 })
const two = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * Each column's share of the sheet's width: wide enough for the longest word
 * of its heading and its widest figure, the names narrower, so all 36 fit an
 * A3 page on its side.
 */
const WEIGHT: Record<string, number> = {
  sr: 4, styleCode: 10, styleName: 8.5, customer: 9, soNumber: 11, moNumber: 11.5, date: 13, colours: 7, bomVersion: 5.5, status: 9,
  orderQty: 6, producedQty: 7.5, pendingQty: 6.5,
  fabricIssuedMtr: 7, fabricConsumedMtr: 7.5, materialIssued: 9.5, materialConsumed: 9.5,
  fabric: 9.5, trims: 8, accessories: 10, labour: 9.5, jobWork: 8, overhead: 8,
  wastageMtr: 6.5, wastageCost: 8, damagedQty: 6.5, damagedCost: 8, rejectedQty: 7.5, rejectedCost: 8, shortageMtr: 7.5, shortageCost: 8,
  actual: 10.5, costPerPc: 8,
}

/** The headings as the sample types them ("Order Qty"), smaller, broken only between words. */
const HEAD: React.CSSProperties = { textTransform: 'none', letterSpacing: 0, fontSize: '6.3px', overflowWrap: 'normal', wordBreak: 'normal', padding: '3px 2px' }

/** A figure of a row or of the Grand Total, as its column prints it. */
function figure(key: string, kind: string, f: RegisterFigures): React.ReactNode {
  const v = f[key as keyof RegisterFigures]
  if (key === 'costPerPc') return v == null ? '' : two(v)
  return kind === 'int' ? int(v ?? 0) : two(v ?? 0)
}

/**
 * Style Costing on paper: the register as the screen shows it — the owner's
 * sample's six column groups, the Grand Total and how the figures are worked
 * out — on an A3 page on its side, in black and white. The rows are the
 * screen's own (GET /production/style-costing/register), rolled up one per
 * style when `?view=style` asks for it (16 Dec 2026: "two options detail mo
 * wise or style wise"), one per MO otherwise.
 */
export default function StyleCostingPrintPage() {
  // Reading the address needs a boundary to wait inside, as the other printed sheets have.
  return (
    <Suspense fallback={<p style={{ padding: 48, color: INK }}>Opening the Style Costing…</p>}>
      <StyleCostingPrint />
    </Suspense>
  )
}

function StyleCostingPrint() {
  const search = useSearchParams()
  const query = search.toString()
  const [data, setData] = useState<CostingRegister | null>(null)
  const [company, setCompany] = useState<Record<string, string | null> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    Promise.all([api.get<{ data: CostingRegister }>(`/production/style-costing/register${query ? `?${query}` : ''}`), api.get<{ data: Record<string, string | null> }>('/masters/company')])
      .then(([m, c]) => {
        setData(m.data)
        setCompany(c.data)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the Style Costing.'))
  }, [query])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data || !company) return <p style={{ padding: 48, color: INK }}>Opening the Style Costing…</p>

  const rows = data.rows
  const total = registerTotal(rows)
  const cols = REGISTER_GROUPS.flatMap((g) => g.cols)

  const view = search.get('view') === 'style' ? 'style' : 'mo'
  const styleRows = view === 'style' ? styleCostingRollup(rows) : []

  // What the paper covers, in words, as the Excel's second line says it.
  const s = (k: string) => search.get(k) ?? ''
  const covers: string[] = []
  if (data.styles.length === 1) {
    const st = data.styles[0]
    covers.push(`Style: ${st.styleCode} — ${st.styleName}`)
    if (st.activeBoms.length) covers.push(`Active BOM: ${st.activeBoms.map((b) => `${b.version}${b.approvedAt ? ` (${dmyOf(b.approvedAt)})` : ''}`).join(', ')}`)
  } else covers.push(`Styles: ${data.styles.length}`)
  if (s('colour')) covers.push(`Colour: ${s('colour')}`)
  if (s('customer')) covers.push(`Customer: ${rows.find((r) => r.customerId === s('customer'))?.customer ?? 'one customer'}`)
  if (s('so')) covers.push(`SO No.: ${s('so')}`)
  if (s('mo')) covers.push(`MO No.: ${s('mo')}`)
  covers.push(`Period: ${data.period.from ? `${dmy(data.period.from)} to ${dmy(data.period.to)}` : `up to ${dmy(data.period.to)}`}`)

  // Each column's share of the width, as a percentage.
  const weights = cols.reduce((t, c) => t + (WEIGHT[c.key] ?? 8), 0)
  const columns: SheetColumn[] = cols.map((c) => ({
    key: c.key,
    head: c.head,
    width: `${(((WEIGHT[c.key] ?? 8) / weights) * 100).toFixed(3)}%`,
    align: c.kind === 'text' ? 'left' : 'right',
  }))

  const docRows: DocRow[] =
    view === 'style'
      ? styleRows.map((st) => ({
          key: st.styleId,
          cells: Object.fromEntries(
            cols.map((c) => {
              switch (c.key) {
                case 'sr':
                  return [c.key, st.sr]
                case 'moNumber':
                  return [c.key, <strong key="mo" style={{ whiteSpace: 'nowrap' }}>{st.moNumber}</strong>]
                case 'soNumber':
                  return [c.key, <span key="so" style={{ whiteSpace: 'nowrap' }}>{st.soNumber}</span>]
                case 'date':
                  return [c.key, <span key="date" style={{ whiteSpace: 'nowrap' }}>{stylePeriod(st.dateFrom, st.dateTo)}</span>]
                case 'styleCode':
                case 'styleName':
                case 'customer':
                case 'colours':
                case 'bomVersion':
                case 'status':
                  return [c.key, st[c.key]]
                case 'actual':
                  return [c.key, <strong key="actual">{two(st.actual)}</strong>]
                default:
                  return [c.key, figure(c.key, c.kind, st)]
              }
            }),
          ),
        }))
      : rows.map((r) => ({
          key: r.moId,
          cells: Object.fromEntries(
            cols.map((c) => {
              switch (c.key) {
                case 'sr':
                  return [c.key, r.sr]
                // Numbers and dates kept whole on one line.
                case 'moNumber':
                  return [c.key, <strong key="mo" style={{ whiteSpace: 'nowrap' }}>{r.moNumber}</strong>]
                case 'soNumber':
                  return [c.key, <span key="so" style={{ whiteSpace: 'nowrap' }}>{r.soNumber ?? '—'}</span>]
                case 'date':
                  return [c.key, <span key="date" style={{ whiteSpace: 'nowrap' }}>{dmyOf(r.date)}</span>]
                case 'styleCode':
                case 'styleName':
                case 'customer':
                case 'colours':
                case 'bomVersion':
                case 'status':
                  return [c.key, r[c.key]]
                case 'actual':
                  return [c.key, <strong key="actual">{two(r.actual)}</strong>]
                default:
                  return [c.key, figure(c.key, c.kind, r)]
              }
            }),
          ),
        }))
  if (rows.length) {
    docRows.push({
      key: 'total',
      total: true,
      shade: true,
      cells: {
        styleCode: 'Grand Total',
        styleName: view === 'style' ? `${styleRows.length} style${styleRows.length === 1 ? '' : 's'} · ${rows.length} MO${rows.length === 1 ? '' : 's'}` : `${rows.length} record${rows.length === 1 ? '' : 's'}`,
        ...Object.fromEntries(cols.slice(10).map((c) => [c.key, figure(c.key, c.kind, total)])),
      },
    })
  }

  return (
    <StoreSheet
      company={company}
      landscape
      paper="A3"
      title="Master Style-wise Production Costing Report"
      number={
        view === 'style'
          ? `${styleRows.length} style${styleRows.length === 1 ? '' : 's'}${data.styles.length === 1 ? '' : ` · ${rows.length} MO${rows.length === 1 ? '' : 's'}`}`
          : `${data.styles.length === 1 ? `${data.styles[0].styleCode} · ` : ''}${rows.length} MO${rows.length === 1 ? '' : 's'}`
      }
      dateLabel="As on"
      date={longDate(new Date().toISOString()) ?? ''}
      backHref="/production/style-costing"
      backLabel="Style Costing"
      bands={[{ label: 'Covers', body: covers.join('   |   ') }]}
      fontSize={6.3}
      groups={REGISTER_GROUPS.map((g) => ({ label: g.label, span: g.cols.length }))}
      headStyle={HEAD}
      columns={columns}
      rows={docRows}
      after={
        <div style={{ marginTop: '10px' }}>
          <Note title="How figures are calculated">
            {(view === 'style' ? STYLE_COSTING_NOTES : STYLE_COSTING_DETAIL_NOTES).map(([term, meaning]) => (
              <div key={term}>
                <strong>{term}:</strong> {meaning}
              </div>
            ))}
          </Note>
        </div>
      }
      signatures={[
        { role: 'Prepared by', who: null },
        { role: 'Checked by', who: null },
        { role: 'Approved by', who: null },
      ]}
      footerNote="Style Costing — internal. Not a tax document."
    />
  )
}
