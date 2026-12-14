'use client'

import { Suspense, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, PartyLine, money, longDate, shortDate, INK, type SheetColumn } from '@/components/print/StoreSheet'
import { DocTable, Eyebrow, SubLine, type DocColumn, type DocRow } from '@/components/print/doc'
import {
  MO_STATUS,
  OPEN_MO,
  byCustomerOf,
  customerKeyOf,
  filterOrders,
  materialsByItem,
  notIssuedByMo,
  orderTotals,
  type Costing,
} from '@/lib/styleCosting'

const STATUS_WORD = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Obsolete' } as const
const pcs = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const m2 = (n: number | null | undefined) => (n == null ? '—' : money(n))
const qty = (n: number, places: number) => n.toLocaleString('en-IN', { maximumFractionDigits: Math.max(0, places) })
/** Actual less estimated, signed: "+1,250.00 (+4.2%)". */
const gap = (actual: number, estimate: number) => {
  if (estimate <= 0) return '—'
  const d = actual - estimate
  if (Math.abs(d) < 0.005) return 'on estimate'
  return `${d > 0 ? '+' : '−'}${money(Math.abs(d))} (${d > 0 ? '+' : '−'}${Math.abs((d / estimate) * 100).toFixed(1)}%)`
}

/**
 * Production → Style Costing on paper (14 Dec 2026, the owner: "a detailed
 * report … in Excel and PDF"): the screen as filtered — the style, each
 * colour's approved BOM, each MO estimated against actual, the material used
 * against plan, the customers and every BOM version — under the letterhead,
 * in black and white. The figures are the screen's own (lib/styleCosting).
 */
export default function PrintStyleCostingPage() {
  // Reading the address needs a boundary to wait inside, as the other printed sheets have.
  return (
    <Suspense fallback={<p style={{ padding: 48, color: INK }}>Opening the costing…</p>}>
      <PrintStyleCosting />
    </Suspense>
  )
}

function PrintStyleCosting() {
  const { styleId } = useParams<{ styleId: string }>()
  const search = useSearchParams()
  const colour = search.get('colour') ?? ''
  const f = { soQuery: search.get('so') ?? '', moQuery: search.get('mo') ?? '', customerKey: search.get('ck') ?? '', from: search.get('from') ?? '', to: search.get('to') ?? '' }
  const scopeAsked = search.get('scope') ?? ''
  const [data, setData] = useState<Costing | null>(null)
  const [company, setCompany] = useState<Record<string, string | null> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const q = colour ? `?colour=${encodeURIComponent(colour)}` : ''
    Promise.all([api.get<{ data: Costing }>(`/production/style-costing/${styleId}${q}`), api.get<{ data: Record<string, string | null> }>('/masters/company')])
      .then(([c, co]) => {
        setData(c.data)
        setCompany(co.data)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the costing.'))
  }, [styleId, colour])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!data || !company) return <p style={{ padding: 48, color: INK }}>Opening the costing…</p>

  const orders = filterOrders(data.orders, f)
  const done = orders.filter((o) => !OPEN_MO.has(o.status))
  const totals = orderTotals(orders)
  const doneTotals = orderTotals(done)
  const notIssued = notIssuedByMo(data.materials)
  // Material use: as the screen had it — completed MOs when there are any, else all so far, or the one MO picked.
  const scope = scopeAsked === 'all' || (scopeAsked === 'done' && done.length) || orders.some((o) => o.id === scopeAsked) ? scopeAsked : done.length ? 'done' : 'all'
  const scopeMos = scope === 'all' ? orders : scope === 'done' ? done : orders.filter((o) => o.id === scope)
  const soFar = scopeMos.some((o) => OPEN_MO.has(o.status))
  const mats = materialsByItem(data.materials, scopeMos)
  const customers = byCustomerOf(orders)
  const customerName = f.customerKey ? (data.orders.find((o) => customerKeyOf(o) === f.customerKey)?.customer ?? f.customerKey) : null
  const period = f.from && f.to ? `${shortDate(f.from)} to ${shortDate(f.to)}` : f.from ? `${shortDate(f.from)} onwards` : f.to ? `up to ${shortDate(f.to)}` : null

  // The main table: each colour's approved BOM now.
  const columns: SheetColumn[] = [
    { key: 'colour', head: 'Colour', width: '16%' },
    { key: 'bom', head: 'BOM', width: '12%' },
    { key: 'material', head: 'Material', width: '10%', align: 'right' },
    { key: 'labour', head: 'Labour', width: '9%', align: 'right' },
    { key: 'overhead', head: 'Overhead', width: '9%', align: 'right' },
    { key: 'cost', head: 'Cost / Pc', width: '10%', align: 'right' },
    { key: 'price', head: 'Price', width: '10%', align: 'right' },
    { key: 'margin', head: 'Margin', width: '8%', align: 'right' },
    { key: 'approved', head: 'Approved', width: '16%' },
  ]
  const rows: DocRow[] = data.colours.map((c, i) => ({
    key: `c-${i}`,
    cells: c.bom
      ? {
          colour: c.colour ?? 'All colours',
          bom: (
            <>
              v{c.bom.version}
              {c.bom.forAllColours && <SubLine>for all colours</SubLine>}
              {c.draft && <SubLine>draft v{c.draft.version} waiting</SubLine>}
            </>
          ),
          material: money(c.bom.material),
          labour: money(c.bom.labour),
          overhead: money(c.bom.overhead),
          cost: <strong>{money(c.bom.cost)}</strong>,
          price: m2(c.bom.price),
          margin: c.bom.margin == null ? '—' : `${c.bom.margin.toFixed(1)}%`,
          approved: (
            <>
              {c.bom.approvedAt ? shortDate(c.bom.approvedAt) : '—'}
              {c.bom.approvedBy && <SubLine>{c.bom.approvedBy}</SubLine>}
            </>
          ),
        }
      : {
          colour: c.colour ?? 'All colours',
          bom: <strong>None approved</strong>,
          material: '',
          labour: '',
          overhead: '',
          cost: '',
          price: '',
          margin: '',
          approved: c.draft ? `draft v${c.draft.version} waiting` : '',
        },
  }))

  const moColumns: DocColumn[] = [
    { key: 'mo', head: 'MO', weight: 13 },
    { key: 'for', head: 'For', weight: 15 },
    { key: 'pieces', head: 'Pieces', weight: 8, align: 'right' },
    { key: 'estimate', head: 'Estimated', weight: 10, align: 'right' },
    { key: 'material', head: 'Material', weight: 9, align: 'right' },
    { key: 'jobWork', head: 'Job Work', weight: 8, align: 'right' },
    { key: 'lo', head: 'Labour & OH', weight: 9, align: 'right' },
    { key: 'actual', head: 'Actual', weight: 10, align: 'right' },
    { key: 'difference', head: 'Difference', weight: 12, align: 'right' },
    { key: 'perPc', head: 'Actual / Pc', weight: 8, align: 'right' },
  ]
  const moRows: DocRow[] = orders.map((o) => {
    const madeAll = o.made + o.madeB
    const open = OPEN_MO.has(o.status)
    const missing = !open ? (notIssued.get(o.id) ?? 0) : 0
    return {
      key: o.id,
      cells: {
        mo: (
          <>
            <strong>{o.moNumber}</strong>
            <SubLine>
              {shortDate(o.date)} · {MO_STATUS[o.status] ?? o.status}
              {o.share < 0.999 ? ` · ${Math.round(o.share * 100)}% of the MO` : ''}
            </SubLine>
          </>
        ),
        for: (
          <>
            {o.customer}
            {(o.soNumber || o.jobWork) && <SubLine>{[o.soNumber, o.jobWork ? 'job work' : null].filter(Boolean).join(' · ')}</SubLine>}
            <SubLine>
              {o.colours.join(', ')}
              {o.versions.length ? ` · v${o.versions.join(', v')}` : ''}
            </SubLine>
          </>
        ),
        pieces: (
          <>
            {pcs(o.planned)}
            <SubLine>{pcs(madeAll)} made</SubLine>
          </>
        ),
        estimate: money(o.estimate),
        material: money(o.actualMaterial),
        jobWork: money(o.jobWorkBilled),
        lo: money(o.labourOverhead),
        actual: <strong>{money(o.actual)}</strong>,
        difference: (
          <>
            {open ? 'in progress' : gap(o.actual, o.estimate)}
            {missing > 0 && <SubLine>{missing} material{missing === 1 ? '' : 's'} never issued</SubLine>}
          </>
        ),
        perPc: madeAll > 0 ? money(o.actual / madeAll) : '—',
      },
    }
  })
  moRows.push({
    key: 'mo-total',
    total: true,
    cells: {
      mo: `${orders.length} MO${orders.length === 1 ? '' : 's'}`,
      for: '',
      pieces: (
        <>
          {pcs(totals.planned)}
          <SubLine>{pcs(totals.made)} made</SubLine>
        </>
      ),
      estimate: money(totals.estimate),
      material: money(totals.material),
      jobWork: money(totals.jobWork),
      lo: money(totals.labourOverhead),
      actual: money(totals.actual),
      difference: (
        <>
          {done.length ? gap(doneTotals.actual, doneTotals.estimate) : 'none completed'}
          {done.length > 0 && done.length < orders.length && <SubLine>completed MOs only</SubLine>}
        </>
      ),
      perPc: '',
    },
  })

  const matColumns: DocColumn[] = [
    { key: 'item', head: 'Material', weight: 30 },
    { key: 'planned', head: 'Planned (BOM)', weight: 12, align: 'right' },
    { key: 'issued', head: 'Issued less Returns', weight: 14, align: 'right' },
    { key: 'difference', head: 'Difference', weight: 16, align: 'right' },
    { key: 'value', head: 'Issued Value', weight: 12, align: 'right' },
    { key: 'diffValue', head: 'Difference ₹', weight: 12, align: 'right' },
  ]
  const matRows: DocRow[] = mats.rows.map((r) => {
    const unit = r.item.uom ? ` ${r.item.uom}` : ''
    const none = !soFar && r.planned > 0 && Math.abs(r.issued) < 0.0005
    const over = r.diff > 0
    return {
      key: r.key,
      cells: {
        item: (
          <>
            <strong>{r.item.name}</strong>
            {r.ownership === 'CUSTOMER_OWNED' && ' (customer’s)'}
            <SubLine>{[r.item.code, [r.item.designNo, r.item.color].filter(Boolean).join(' · '), r.item.category].filter(Boolean).join(' · ')}</SubLine>
          </>
        ),
        planned: r.planned > 0 ? `${qty(r.planned, r.item.places)}${unit}` : 'not in BOM',
        issued: (
          <>
            {qty(r.issued, r.item.places)}
            {unit}
            {r.extra > 0 && <SubLine>incl. up to {qty(r.extra, r.item.places)} extra approved</SubLine>}
          </>
        ),
        difference:
          r.diff === 0
            ? 'as planned'
            : none
              ? 'none issued'
              : !over && soFar
                ? `${qty(-r.diff, r.item.places)}${unit} not issued yet`
                : `${over ? '+' : '−'}${qty(Math.abs(r.diff), r.item.places)}${unit}${r.diffPct != null ? ` (${over ? '+' : '−'}${Math.abs(r.diffPct).toFixed(1)}%)` : ''}`,
        value: r.ownership === 'CUSTOMER_OWNED' && r.value === 0 ? '—' : money(r.value),
        diffValue: r.diffValue == null || r.diff === 0 || (!over && soFar) || Math.abs(r.issued) < 0.0005 ? '—' : `${over ? '+' : '−'}${money(Math.abs(r.diffValue))}`,
      },
    }
  })
  if (matRows.length)
    matRows.push({
      key: 'mat-total',
      total: true,
      cells: {
        item: `${mats.rows.length} material${mats.rows.length === 1 ? '' : 's'}`,
        planned: '',
        issued: '',
        difference: '',
        value: money(mats.totals.value),
        diffValue: soFar
          ? mats.totals.over > 0.005
            ? `+${money(mats.totals.over)} over so far`
            : 'none over'
          : Math.abs(mats.totals.net) < 0.005
            ? 'as planned'
            : `${mats.totals.net > 0 ? '+' : '−'}${money(Math.abs(mats.totals.net))}`,
      },
    })
  const scopeLabel = scope === 'all' ? `all ${orders.length} MOs, so far` : scope === 'done' ? `${done.length} completed MO${done.length === 1 ? '' : 's'}` : (orders.find((o) => o.id === scope)?.moNumber ?? '')

  const section = (title: string, sub: string | null, table: React.ReactNode) => (
    <div style={{ marginTop: '10px', breakInside: 'avoid-page' }}>
      <Eyebrow>
        {title}
        {sub ? ` — ${sub}` : ''}
      </Eyebrow>
      <div style={{ marginTop: '3px' }}>{table}</div>
    </div>
  )

  return (
    <StoreSheet
      company={company}
      title="Style Costing"
      number={data.style.code}
      dateLabel="As on"
      date={longDate(new Date().toISOString()) ?? ''}
      backHref={`/production/style-costing?style=${data.style.id}`}
      backLabel="Style Costing"
      party={{
        heading: 'Style,',
        name: `${data.style.code} — ${data.style.name}`,
        lines: (
          <>
            <PartyLine label="Brand" value={data.style.brand} />
            <PartyLine label="Garment" value={data.style.garment} />
            <PartyLine label="Size run" value={data.style.sizeRun} />
            <PartyLine label="Colours" value={data.style.colours.join(', ') || null} />
          </>
        ),
        meta: [
          ['Colour', colour || 'All colours'],
          ['Customer', customerName ?? 'Every customer'],
          ['MOs made', period ?? 'Any date'],
          ['MO / SO no.', f.moQuery.trim() || null],
          ['MOs', `${orders.length} (${done.length} completed)`],
          ['Pieces', `${pcs(totals.planned)} planned · ${pcs(totals.made)} made`],
        ],
      }}
      columns={columns}
      rows={rows}
      after={
        <>
          {section(
            'Estimated vs actual',
            '₹',
            orders.length ? <DocTable columns={moColumns} rows={moRows} fontSize={8.5} /> : <div style={{ fontSize: '9.5px' }}>No MO matches these filters.</div>,
          )}
          {section(
            'Material use & wastage',
            scopeLabel,
            matRows.length ? <DocTable columns={matColumns} rows={matRows} fontSize={8.5} /> : <div style={{ fontSize: '9.5px' }}>No material planned or issued for these MOs yet.</div>,
          )}
          {customers.length > 0 &&
            section(
              'By customer',
              null,
              <DocTable
                columns={[
                  { key: 'customer', head: 'Customer', weight: 34 },
                  { key: 'mos', head: 'MOs', weight: 8, align: 'right' },
                  { key: 'planned', head: 'Pieces Planned', weight: 14, align: 'right' },
                  { key: 'made', head: 'Pieces Made', weight: 14, align: 'right' },
                  { key: 'estimate', head: 'Estimated (₹)', weight: 16, align: 'right' },
                  { key: 'perPc', head: 'Cost / Pc (₹)', weight: 14, align: 'right' },
                ]}
                rows={customers.map((c) => ({
                  key: c.key,
                  cells: {
                    customer: c.customer,
                    mos: c.orders,
                    planned: pcs(c.planned),
                    made: pcs(c.made),
                    estimate: money(c.estimate),
                    perPc: c.planned > 0 ? money(c.estimate / c.planned) : '—',
                  },
                }))}
                fontSize={8.5}
              />,
            )}
          {section(
            'BOM version history',
            'oldest first',
            <DocTable
              columns={[
                { key: 'version', head: 'Version', weight: 10 },
                { key: 'colours', head: 'Colours', weight: 18 },
                { key: 'status', head: 'Status', weight: 10 },
                { key: 'material', head: 'Material', weight: 10, align: 'right' },
                { key: 'labour', head: 'Labour', weight: 9, align: 'right' },
                { key: 'overhead', head: 'Overhead', weight: 9, align: 'right' },
                { key: 'cost', head: 'Cost / Pc', weight: 10, align: 'right' },
                { key: 'change', head: 'Change', weight: 9, align: 'right' },
                { key: 'price', head: 'Price', weight: 9, align: 'right' },
                { key: 'approved', head: 'Approved', weight: 14 },
              ]}
              rows={data.versions.map((v) => ({
                key: v.id,
                muted: v.status === 'OBSOLETE',
                cells: {
                  version: (
                    <>
                      v{v.version}
                      {v.copiedFrom && <SubLine>from v{v.copiedFrom}</SubLine>}
                    </>
                  ),
                  colours: v.colours.join(', ') || 'All colours',
                  status: STATUS_WORD[v.status],
                  material: money(v.material),
                  labour: money(v.labour),
                  overhead: money(v.overhead),
                  cost: money(v.cost),
                  change: v.costChange == null ? 'first' : v.costChange === 0 ? 'no change' : `${v.costChange > 0 ? '+' : '−'}${money(Math.abs(v.costChange))}`,
                  price: m2(v.price),
                  approved: (
                    <>
                      {v.approvedAt ? shortDate(v.approvedAt) : '—'}
                      {v.approvedBy && <SubLine>{v.approvedBy}</SubLine>}
                    </>
                  ),
                },
              }))}
              fontSize={8.5}
            />,
          )}
          <div style={{ marginTop: '10px' }}>
            <Note title="How these figures are worked out">
              Estimated = pieces planned × the cost per piece of the BOM version each MO line is made to. Actual = material issued to the MO less what came back
              from the floor, at stock cost, plus job workers&rsquo; bills before GST, plus the BOM&rsquo;s labour and overhead (no actual labour is recorded yet).
              An MO still in production shows its cost so far; its difference is shown once it is completed. Planned material is the MO&rsquo;s material plan;
              &ldquo;none issued&rdquo; on a completed MO means the store never issued it, so the actual leaves it out. An MO that makes other styles or colours too
              is shared by pieces planned.
            </Note>
          </div>
        </>
      }
      signatures={[
        { role: 'Prepared by', who: null },
        { role: 'Checked by', who: null },
        { role: 'Approved by', who: null },
      ]}
      footerNote="Internal costing of a style. Not for the customer, and not a tax document."
    />
  )
}
