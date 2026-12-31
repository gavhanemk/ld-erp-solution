'use client'

import { StoreSheet, Dash, Note, PartyLine, TotalsBox, WordsAndTotals, qty, longDate, shortDate, type SheetColumn } from '@/components/print/StoreSheet'
import { CODE, SizeCell } from '@/components/print/doc'
import type { PrintHeader } from '@/components/print/preview'
import type { MoSummary } from '@/components/production/MoSummaryCard'

/**
 * A manufacturing order as a document (26 Dec 2026, the owner: "preview of MO also look structured, elegant,
 * professional like SO"): the letterhead, who it is made for with the order's own facts beside it, the lines
 * with each size's pieces, and the totals — laid out as the sales order is. Drawn by the MO form's preview
 * before it saves, from the same summary the server builds for it.
 */

const SUB: React.CSSProperties = { fontSize: '8.5px', marginTop: '1px' }
const PURPOSE: Record<MoSummary['mo']['purpose'], string> = {
  ORDER: 'Against a sales order',
  STOCK: 'For stock',
  SAMPLE: 'Sample',
  CUSTOMER: "Customer's order",
}
const BOM_WORD: Record<string, string> = { APPROVED: 'Approved', DRAFT: 'Draft', OBSOLETE: 'Outdated' }

export function ManufacturingOrderDocument({ header, data }: { header: PrintHeader; data: MoSummary }) {
  const { mo } = data
  const customer = mo.so?.customer.name ?? mo.customer?.name ?? null
  const pieces = mo.lines.reduce((s, l) => s + l.totalQty, 0)
  const colours = new Set(mo.lines.map((l) => l.color).filter(Boolean)).size
  const pct = (n: number) => `${n}%`

  const columns: SheetColumn[] = [
    { key: 'sn', head: 'S.N', width: pct(4), align: 'center' },
    { key: 'code', head: 'Item code', width: pct(11) },
    { key: 'item', head: 'Item & style', width: pct(27) },
    { key: 'colour', head: 'Colour', width: pct(10) },
    { key: 'bom', head: 'BOM', width: pct(12) },
    { key: 'sizes', head: 'Size · Pieces', width: pct(30) },
    { key: 'uom', head: 'UOM', width: pct(6), align: 'center' },
  ]
  const rows = mo.lines.map((l, i) => ({
    key: l.id,
    cells: {
      sn: i + 1,
      code: <div style={CODE}>{l.itemCode ?? '—'}</div>,
      item: (
        <>
          <div style={{ fontWeight: 700 }}>{l.itemName ?? l.style.name}</div>
          <div style={SUB}>
            Style <span style={CODE}>{l.style.code}</span>
            {l.style.name && l.style.name !== l.itemName ? ` · ${l.style.name}` : ''}
          </div>
        </>
      ),
      colour: l.color || '—',
      bom: l.bom ? (
        <>
          <div style={CODE}>v{l.bom.version}</div>
          <div style={SUB}>{BOM_WORD[l.bom.status] ?? l.bom.status}</div>
        </>
      ) : (
        <div style={SUB}>No BOM yet</div>
      ),
      sizes: <SizeCell pairs={l.sizes.filter((s) => s.qty > 0).map((s) => ({ code: s.size.code, qty: s.qty }))} total={l.totalQty} />,
      uom: 'pcs',
    },
  }))

  const banner = data.willRelease
    ? null
    : mo.status === 'DRAFT'
      ? 'DRAFT — not released to the floor yet. Nothing is cut or issued against it until it is released.'
      : null

  return (
    <StoreSheet
      company={header.company}
      title={header.template.title && header.template.title.trim().toUpperCase() !== 'MO' ? header.template.title : 'Manufacturing Order'}
      number={mo.moNumber}
      dateLabel="Start date"
      date={longDate(mo.plannedStartDate) ?? ''}
      backHref="/production/orders"
      backLabel="Manufacturing orders"
      banner={banner}
      party={{
        heading: 'Made for,',
        name: customer ?? (mo.purpose === 'STOCK' ? 'Our own stock' : PURPOSE[mo.purpose]),
        lines: (
          <>
            <PartyLine label="Sales order" value={mo.so?.soNumber ?? null} mono />
            <PartyLine label="Brand" value={mo.brand.name} />
            <PartyLine label="Customer's brand" value={mo.outsideBrand?.name ?? null} />
            <PartyLine label="Work" value={mo.isJobWork ? "Job work, on the customer's fabric" : 'Own production'} />
          </>
        ),
        meta: [
          ['MO No', mo.moNumber, true],
          ['Start', shortDate(mo.plannedStartDate) ?? '—', true],
          ['Due', shortDate(mo.plannedEndDate) ?? '—', true],
          ['Purpose', PURPOSE[mo.purpose]],
          ['Status', data.willRelease ? 'Released to the floor' : mo.status === 'DRAFT' ? 'Draft' : mo.status.charAt(0) + mo.status.slice(1).toLowerCase()],
        ],
      }}
      bands={[
        {
          label: 'Routing',
          body: mo.routing ? (
            <span>
              <span style={CODE}>{mo.routing.code}</span> · {mo.routing.name}
            </span>
          ) : (
            'Not set yet — the stages are set on the order after it is saved.'
          ),
        },
        !!data.changes?.length && {
          label: 'What changed',
          strong: true,
          body: (
            <ul style={{ margin: 0, paddingLeft: '14px' }}>
              {data.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ),
        },
      ]}
      columns={columns}
      rows={rows}
      after={
        <WordsAndTotals
          left={<Note title="Notes for the floor">{mo.notes || <Dash />}</Note>}
          totals={
            <TotalsBox
              rows={[
                { label: 'Lines', value: qty(mo.lines.length) },
                { label: 'Colours', value: qty(colours) },
              ]}
              totalLabel="Total pieces"
              total={qty(pieces)}
            />
          }
        />
      }
      signatures={[{ role: 'Prepared by' }, { role: 'Production Manager' }]}
      footerNote={header.template.footerNote ?? 'Manufacturing order for the production floor. Not a sales or tax document.'}
    />
  )
}
