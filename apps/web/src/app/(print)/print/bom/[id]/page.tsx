'use client'

import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { api, ApiError } from '@/lib/api'
import { StoreSheet, Note, PartyLine, TotalsBox, WordsAndTotals, money, longDate, shortDate, INK, NUM, type SheetColumn } from '@/components/print/StoreSheet'
import { DocTable, Eyebrow, HAIR, SubLine, type DocRow } from '@/components/print/doc'
import { itemShade } from '@/lib/items'

/** One BOM as GET /masters/bom/:id sends it; the costing is absent for anyone without "See costs & margins". */
interface Bom {
  id: string
  version: string
  color: string | null
  colors?: string[]
  status: 'DRAFT' | 'APPROVED' | 'OBSOLETE'
  notes: string | null
  createdAt: string
  approvedAt: string | null
  approvedBy?: { name: string } | null
  pricedAt?: string | null
  pricedBy?: { name: string } | null
  copiedFrom?: { version: string; color: string | null; style: { code: string } } | null
  totalCost: string | number | null
  labourCost?: string | number | null
  jobWorkCost?: string | number | null
  overheadCost?: string | number | null
  costPerPiece?: string | number | null
  marginPercent?: string | number | null
  sellingPrice?: string | number | null
  style: { code: string; name: string; colors: string[]; brand?: { name: string } | null }
  baseSize?: { code: string; label: string } | null
  routing?: { code: string; name: string; steps?: Array<{ sequence: number; operation?: { name: string } | null; department?: { name: string } | null }> } | null
  /** Each colour's cost, on a BOM whose lines differ by colour (21 Dec 2026); cost and price absent for whoever may not see costs. */
  colourCosts?: Array<{ colour: string; materialCost: string | number | null; costPerPiece: string | number | null; sellingPrice: string | number | null }>
  lines: Array<{
    id: string
    /** The BOM colours it is for; none = every colour. */
    colors?: string[]
    effectiveQty: string | number
    unitCost?: string | number | null
    totalCost?: string | number | null
    customerSupplied: boolean
    notes: string | null
    department?: { name: string } | null
    componentItem: {
      code: string
      name: string
      designNo?: string | null
      color?: string | null
      styleId?: string | null
      uom?: { symbol: string } | null
      category?: { name: string; parent?: { name: string } | null } | null
    }
    sizes: Array<{ effectiveQty: string | number; size: { code: string; label: string; sequence: number } }>
  }>
  costLines?: Array<{ id: string; kind: 'LABOUR' | 'JOB_WORK' | 'OVERHEAD'; name: string; basis: 'PER_PIECE' | 'PERCENT'; value: string | number; amount: string | number; department?: { name: string } | null; supplier?: { name: string } | null; completeOutsource?: boolean }>
}

const STATUS_WORD = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Obsolete' } as const
const num = (v: unknown) => (v == null || v === '' ? null : Number(v))
/** A quantity per piece, to the four places a BOM keeps and no fewer than two. */
const q4 = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

/**
 * One BOM on paper (14 Dec 2026, the owner: "a detailed report … like a
 * professional ERP's"): the style and what the BOM is for, every material
 * with its process, quantity per piece, rate and amount, the labour and
 * overhead, the quantities that differ by size, and the costing. Printed in
 * black and white, as every document is. Whoever may not see costs gets the
 * same sheet without rates, amounts or the costing.
 */
export default function PrintBom() {
  const { id } = useParams<{ id: string }>()
  const [bom, setBom] = useState<Bom | null>(null)
  const [company, setCompany] = useState<Record<string, string | null> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    Promise.all([api.get<{ data: Bom }>(`/masters/bom/${id}`), api.get<{ data: Record<string, string | null> }>('/masters/company')])
      .then(([b, c]) => {
        setBom(b.data)
        setCompany(c.data)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the BOM.'))
  }, [id])
  if (error) return <p style={{ padding: 48, color: INK }}>{error}</p>
  if (!bom || !company) return <p style={{ padding: 48, color: INK }}>Opening the BOM…</p>

  const colours = bom.colors?.length ? bom.colors : bom.color ? [bom.color] : []
  // The costing is sent only to those who may see it.
  const costs = bom.costPerPiece !== undefined
  const material = num(bom.totalCost) ?? 0
  const labour = num(bom.labourCost) ?? 0
  const jobWork = num(bom.jobWorkCost) ?? 0
  const overhead = num(bom.overheadCost) ?? 0
  const cost = num(bom.costPerPiece) ?? material + labour + jobWork + overhead
  const price = num(bom.sellingPrice)
  const margin = num(bom.marginPercent) ?? (price && price > 0 ? ((price - cost) / price) * 100 : null)
  // A BOM whose lines differ by colour (21 Dec 2026): each line says its colours; each colour's cost below.
  const order = colours.map((c) => c.trim().toLowerCase())
  const colourCosts = [...(bom.colourCosts ?? [])].sort((a, b) => order.indexOf(a.colour.trim().toLowerCase()) - order.indexOf(b.colour.trim().toLowerCase()))
  const byColour = colourCosts.length > 0

  const columns: SheetColumn[] = [
    { key: 'sn', head: 'S.N', width: '5%', align: 'center' },
    { key: 'item', head: 'Material', width: costs ? '37%' : '49%' },
    { key: 'process', head: 'Process', width: '14%' },
    { key: 'whose', head: 'Whose', width: '9%' },
    { key: 'qty', head: 'Qty / Pc', width: '13%', align: 'right' },
    ...(costs
      ? ([
          { key: 'rate', head: 'Rate (₹)', width: '10%', align: 'right' },
          { key: 'amount', head: 'Amount / Pc (₹)', width: '12%', align: 'right' },
        ] as SheetColumn[])
      : []),
  ]
  const rows: DocRow[] = bom.lines.map((l, i) => {
    const it = l.componentItem
    const shade = itemShade(it)
    const category = [it.category?.parent?.name, it.category?.name].filter(Boolean).join(' › ')
    return {
      key: l.id,
      cells: {
        sn: i + 1,
        item: (
          <>
            <div style={{ fontWeight: 700 }}>{it.name}</div>
            {shade && <SubLine>{shade}</SubLine>}
            <SubLine>{[it.code, category].filter(Boolean).join(' · ')}</SubLine>
            {byColour && <SubLine>For: {l.colors?.length ? l.colors.join(', ') : 'all colours'}</SubLine>}
            {l.notes && <SubLine>{l.notes}</SubLine>}
          </>
        ),
        process: l.department?.name ?? '—',
        whose: l.customerSupplied ? 'Customer’s' : 'Ours',
        qty: `${q4(l.effectiveQty)} ${it.uom?.symbol ?? ''}`,
        rate: num(l.unitCost) == null ? '—' : money(Number(l.unitCost)),
        amount: num(l.totalCost) == null ? '—' : money(Number(l.totalCost)),
      },
    }
  })
  if (costs && bom.costLines?.length) {
    rows.push({ key: 'lo', cells: { sn: '', item: <strong>Labour, job work and overhead</strong>, process: '', whose: '', qty: '', rate: '', amount: '' } })
    bom.costLines.forEach((c, i) =>
      rows.push({
        key: c.id,
        cells: {
          sn: bom.lines.length + i + 1,
          item: (
            <>
              <div style={{ fontWeight: 700 }}>{c.name}</div>
              <SubLine>{c.kind === 'LABOUR' ? 'Labour' : c.kind === 'JOB_WORK' ? 'Job work' : 'Overhead'}{c.kind === 'JOB_WORK' && c.supplier ? ` · ${c.supplier.name}` : ''}{c.basis === 'PERCENT' ? ` · ${Number(c.value)}% of material, labour and job work` : ''}</SubLine>
            </>
          ),
          process: c.department?.name ?? '—',
          whose: '',
          qty: '',
          rate: c.basis === 'PER_PIECE' ? money(Number(c.value)) : '—',
          amount: money(Number(c.amount)),
        },
      }),
    )
  }

  // The lines whose quantity differs by size, in a grid of the sizes they name.
  const sized = bom.lines.filter((l) => l.sizes.length)
  const sizes = [...new Map(sized.flatMap((l) => l.sizes.map((z) => [z.size.code, z.size] as const))).values()].sort((a, b) => a.sequence - b.sequence)

  const approvedOrNow = bom.approvedAt ?? bom.createdAt
  return (
    <StoreSheet
      company={company}
      title="Bill of Materials"
      number={`${bom.style.code} v${bom.version}`}
      dateLabel={bom.approvedAt ? 'Approved' : 'Made'}
      date={longDate(approvedOrNow) ?? ''}
      backHref="/masters/bom"
      backLabel="Bill of Materials"
      banner={
        bom.status === 'DRAFT'
          ? 'DRAFT — not approved yet: orders and MOs do not use this BOM.'
          : bom.status === 'OBSOLETE'
            ? 'OBSOLETE — no longer in use, kept for the record.'
            : null
      }
      party={{
        heading: 'Style,',
        name: `${bom.style.code} — ${bom.style.name}`,
        lines: (
          <>
            <PartyLine label="Brand" value={bom.style.brand?.name ?? null} />
            <PartyLine label="Colours" value={colours.length ? colours.join(', ') : 'All colours'} />
            <PartyLine label="Base size" value={bom.baseSize ? bom.baseSize.label || bom.baseSize.code : null} />
            <PartyLine label="Routing" value={bom.routing ? `${bom.routing.code} — ${bom.routing.name}` : null} />
          </>
        ),
        meta: [
          ['BOM', `${bom.style.code} v${bom.version}`, true],
          ['Status', STATUS_WORD[bom.status]],
          [bom.approvedAt ? 'Approved on' : 'Made on', shortDate(approvedOrNow), true],
          ['Approved by', bom.approvedBy?.name ?? null],
          ['Copied from', bom.copiedFrom ? `${bom.copiedFrom.style.code} v${bom.copiedFrom.version}${bom.copiedFrom.color ? ` ${bom.copiedFrom.color}` : ''}` : null],
          ['Materials', String(bom.lines.length)],
        ],
      }}
      columns={columns}
      rows={rows}
      after={
        <>
          {sizes.length > 0 && (
            <div style={{ marginTop: '8px' }}>
              <Eyebrow>Quantity per piece by size</Eyebrow>
              <DocTable
                columns={[
                  { key: 'item', head: 'Material', weight: 3 },
                  ...sizes.map((z) => ({ key: z.code, head: z.code, weight: 1, align: 'right' as const })),
                ]}
                rows={sized.map((l) => {
                  const by = new Map(l.sizes.map((z) => [z.size.code, z.effectiveQty]))
                  return {
                    key: `s-${l.id}`,
                    cells: {
                      item: `${l.componentItem.name} (${l.componentItem.uom?.symbol ?? ''})`,
                      ...Object.fromEntries(sizes.map((z) => [z.code, by.has(z.code) ? q4(by.get(z.code)) : q4(l.effectiveQty)])),
                    },
                  }
                })}
                style={{ marginTop: '3px' }}
              />
              <SubLine>A size not set uses the base size&rsquo;s quantity{bom.baseSize ? ` (${bom.baseSize.label || bom.baseSize.code})` : ''}.</SubLine>
            </div>
          )}
          {byColour && (
            <div style={{ marginTop: '8px' }}>
              <Eyebrow>{costs ? 'Cost per colour' : 'Material per colour'}</Eyebrow>
              <DocTable
                columns={[
                  { key: 'colour', head: 'Colour', weight: 3 },
                  { key: 'material', head: 'Material / Pc (₹)', weight: 2, align: 'right' as const },
                  ...(costs ? [{ key: 'cost', head: 'Cost / Pc (₹)', weight: 2, align: 'right' as const }, { key: 'price', head: 'Selling price (₹)', weight: 2, align: 'right' as const }] : []),
                ]}
                rows={colourCosts.map((c) => ({
                  key: `c-${c.colour}`,
                  cells: {
                    colour: c.colour,
                    material: num(c.materialCost) == null ? '—' : money(Number(c.materialCost)),
                    cost: num(c.costPerPiece) == null ? '—' : money(Number(c.costPerPiece)),
                    price: num(c.sellingPrice) == null ? 'Style price' : money(Number(c.sellingPrice)),
                  },
                }))}
                style={{ marginTop: '3px' }}
              />
              <SubLine>Each colour&rsquo;s material is the lines for all colours plus its own. The costing below is {colours[0] ?? 'the first colour'}&rsquo;s.</SubLine>
            </div>
          )}
          {costs ? (
            <WordsAndTotals
              left={<Note title="Note">{bom.notes?.trim() || 'Rates are the BOM’s own, set when it was costed. A customer’s material on job work is at no cost to us.'}</Note>}
              totals={
                <>
                  <TotalsBox
                    rows={[
                      { label: 'Material', value: money(material) },
                      { label: 'Labour', value: money(labour) },
                      { label: 'Job Work', value: money(jobWork) },
                      { label: 'Overhead', value: money(overhead) },
                    ]}
                    totalLabel="Cost per piece"
                    total={`₹ ${money(cost)}`}
                  />
                  <PriceLine label="Selling price (before GST)" value={price == null ? 'Not priced' : `₹ ${money(price)}`} />
                  <PriceLine label="Margin" value={margin == null ? '—' : `${margin.toFixed(1)}%`} />
                  {bom.pricedBy && <PriceLine label="Priced by" value={`${bom.pricedBy.name}${bom.pricedAt ? `, ${shortDate(bom.pricedAt)}` : ''}`} />}
                </>
              }
            />
          ) : (
            bom.notes?.trim() && (
              <div style={{ marginTop: '8px' }}>
                <Note title="Note">{bom.notes}</Note>
              </div>
            )
          )}
        </>
      }
      signatures={[
        { role: 'Prepared by', who: null },
        { role: 'Checked by', who: null },
        { role: 'Approved by', who: bom.approvedBy?.name ?? null },
      ]}
      footerNote="Bill of materials for one piece. Not a tax document."
    />
  )
}

/** One line under the costing box: the price, the margin, who priced it. */
function PriceLine({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 8px minmax(92px, auto)', alignItems: 'baseline', gap: '6px', padding: '3.5px 9px', fontSize: '10px', borderTop: HAIR }}>
      <span>{label}</span>
      <span>:</span>
      <span style={{ textAlign: 'right', fontWeight: 600, ...NUM }}>{value}</span>
    </div>
  )
}
