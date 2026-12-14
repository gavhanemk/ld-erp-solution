'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, money, longDate, shortDate, INK, type SheetColumn } from '@/components/print/StoreSheet'
import { SubLine, type DocRow } from '@/components/print/doc'
import { sumFigures, type MasterCosting } from '@/lib/styleCosting'

const pcs = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const m2 = (n: number | null | undefined) => (n == null ? '—' : money(n))
const signed = (n: number | null | undefined) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`)

/**
 * Style Costing — the master report on paper (14 Dec 2026, the owner: "for
 * the PDF, one row per style"): every style the filters leave, one ruled row
 * each — its orders, pieces, estimated and actual cost head by head, sales
 * and margin — and the grand total, on an A4 page on its side, in black and
 * white. The rows are the screen's own (GET /production/style-costing/master).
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
  const [data, setData] = useState<MasterCosting | null>(null)
  const [company, setCompany] = useState<Record<string, string | null> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    Promise.all([api.get<{ data: MasterCosting }>(`/production/style-costing/master${query ? `?${query}` : ''}`), api.get<{ data: Record<string, string | null> }>('/masters/company')])
      .then(([m, c]) => {
        setData(m.data)
        setCompany(c.data)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the Style Costing.'))
  }, [query])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data || !company) return <p style={{ padding: 48, color: INK }}>Opening the Style Costing…</p>

  const styles = data.styles
  const total = sumFigures(styles)
  const doneMos = data.mos.filter((r) => r.kind === 'MO' && r.done)
  const doneTotal = sumFigures(doneMos)
  const making = data.mos.filter((r) => r.kind === 'MO' && r.made + r.madeB > 0)
  const madeAll = making.reduce((t, r) => t + r.made + r.madeB, 0)
  const perPiece = madeAll > 0 ? making.reduce((t, r) => t + r.actual, 0) / madeAll : null

  // What the paper covers, in words.
  const s = (k: string) => search.get(k) ?? ''
  const customerName = s('customer') ? (data.mos.find((r) => r.customerId === s('customer'))?.customer ?? 'one customer') : ''
  const filters = [
    s('style') && styles[0] ? `Style: ${styles[0].styleCode} — ${styles[0].styleName}` : 'Every style',
    s('colour') && `Colour: ${s('colour')}`,
    customerName && `Customer: ${customerName}`,
    s('so') && `SO No.: ${s('so')}`,
    s('mo') && `MO No.: ${s('mo')}`,
    s('from') && s('to') ? `${shortDate(s('from'))} to ${shortDate(s('to'))}` : s('from') ? `From ${shortDate(s('from'))}` : s('to') ? `Up to ${shortDate(s('to'))}` : 'Every date',
  ]
    .filter(Boolean)
    .join('   ·   ')

  const columns: SheetColumn[] = [
    { key: 'sr', head: 'Sr.', width: '3%', align: 'center' },
    { key: 'style', head: 'Style', width: '14%' },
    { key: 'orders', head: 'MOs / SOs', width: '5%', align: 'right' },
    { key: 'pieces', head: 'Pcs Planned / Made', width: '6.5%', align: 'right' },
    { key: 'estimate', head: 'Estimated', width: '7%', align: 'right' },
    { key: 'material', head: 'Material', width: '7%', align: 'right' },
    { key: 'labour', head: 'Labour', width: '6%', align: 'right' },
    { key: 'jobWork', head: 'Job Work', width: '5.5%', align: 'right' },
    { key: 'overhead', head: 'Overhead', width: '5.5%', align: 'right' },
    { key: 'actual', head: 'Actual', width: '7%', align: 'right' },
    { key: 'difference', head: 'Act. − Est. (done)', width: '6.5%', align: 'right' },
    { key: 'perPiece', head: 'Actual / Pc', width: '5.5%', align: 'right' },
    { key: 'lost', head: 'Scrap + B (₹)', width: '5.5%', align: 'right' },
    { key: 'invoiced', head: 'Invoiced', width: '7%', align: 'right' },
    { key: 'margin', head: 'Margin', width: '7%', align: 'right' },
    { key: 'marginPct', head: 'Margin %', width: '5%', align: 'right' },
  ]
  const rows: DocRow[] = styles.map((st, i) => {
    const made = st.made + st.madeB
    return {
      key: st.styleId,
      cells: {
        sr: i + 1,
        style: (
          <>
            <strong>{st.styleCode}</strong>
            <SubLine>{st.styleName}</SubLine>
            {st.colours && <SubLine>{st.colours}</SubLine>}
          </>
        ),
        orders: (
          <>
            {st.mos}
            <SubLine>{st.sos} SO{st.sos === 1 ? '' : 's'}</SubLine>
          </>
        ),
        pieces: (
          <>
            {pcs(st.planned)}
            <SubLine>{pcs(made)} made</SubLine>
          </>
        ),
        estimate: money(st.estimate),
        material: money(st.material),
        labour: money(st.labour),
        jobWork: money(st.jobWork),
        overhead: money(st.overhead),
        actual: <strong>{money(st.actual)}</strong>,
        difference: (
          <>
            {signed(st.difference)}
            {st.difference != null && (Math.abs(st.matQtyVar) >= 0.005 || Math.abs(st.matRateVar) >= 0.005) && (
              <SubLine>
                qty {signed(st.matQtyVar)} · rate {signed(st.matRateVar)}
              </SubLine>
            )}
          </>
        ),
        perPiece: m2(st.perPiece),
        lost: money(st.scrappedValue + st.bGradeValue),
        invoiced: st.invoiced ? money(st.invoiced) : '—',
        margin: st.invoiced ? signed(st.margin) : '—',
        marginPct: st.marginPct == null ? '—' : `${st.marginPct.toFixed(1)}%`,
      },
    }
  })
  rows.push({
    key: 'total',
    total: true,
    shade: true,
    cells: {
      sr: '',
      style: `Grand total · ${styles.length} style${styles.length === 1 ? '' : 's'}`,
      orders: (
        <>
          {styles.reduce((t, x) => t + x.mos, 0)}
          <SubLine>{styles.reduce((t, x) => t + x.sos, 0)} SOs</SubLine>
        </>
      ),
      pieces: (
        <>
          {pcs(total.planned)}
          <SubLine>{pcs(total.made + total.madeB)} made</SubLine>
        </>
      ),
      estimate: money(total.estimate),
      material: money(total.material),
      labour: money(total.labour),
      jobWork: money(total.jobWork),
      overhead: money(total.overhead),
      actual: money(total.actual),
      difference: doneMos.length ? signed(doneTotal.actual - doneTotal.estimate) : '—',
      perPiece: m2(perPiece),
      lost: money(total.scrappedValue + total.bGradeValue),
      invoiced: money(total.invoiced),
      margin: total.invoiced ? signed(total.margin) : '—',
      marginPct: total.invoiced > 0 ? `${((total.margin / total.invoiced) * 100).toFixed(1)}%` : '—',
    },
  })

  return (
    <StoreSheet
      company={company}
      landscape
      title="Style Costing"
      number={`${styles.length} style${styles.length === 1 ? '' : 's'}`}
      dateLabel="As on"
      date={longDate(new Date().toISOString()) ?? ''}
      backHref="/production/style-costing"
      backLabel="Style Costing"
      bands={[{ label: 'Filters', body: filters }]}
      columns={columns}
      rows={rows}
      after={
        <div style={{ marginTop: '10px' }}>
          <Note title="How these figures are worked out">
            All amounts in ₹, before GST. Estimated = the BOM version each MO line is made to × pieces planned. Actual = material issued less returns at
            stock cost + labour (pieces done at each step of our floor × its rate; the BOM&rsquo;s on pieces made where the floor recorded nothing) + job work
            (bills, else charges booked on returns) + the BOM&rsquo;s overhead on pieces made. An MO still in production counts so far; Act. − Est. counts
            completed MOs only; under it, the material part from quantity (used more or less than the BOM, size by size) and from rate (issued at a price other than the BOM&rsquo;s). Scrap + B = scrapped and B-grade pieces at the BOM cost a piece. Invoiced is less credit notes; margin = invoiced − pieces
            invoiced × the actual cost a piece made of the order&rsquo;s own MOs.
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
